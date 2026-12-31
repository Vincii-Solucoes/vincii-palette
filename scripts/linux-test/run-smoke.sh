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
# Resumo (1.7): no fim, as conferências obrigatórias do app (a lista info.required do smoke.json: memória, conta escondida,
# corretor) e, com MAIL_HOST, as do e-mail pela lista REQUIRED do scripts/mail-test/summary.js — montado em /summary.js:
#   -v "$PWD/../mail-test/summary.js:/summary.js:ro"
# O script sai com 1 se o app não saiu bem, se faltou uma parte ou se alguma conferência obrigatória faltou ou falhou.
# Como num computador de verdade: sem um idioma UTF-8 o Chromium derruba o app ao receber um arquivo arrastado com acento
# no nome (1.9; medido com LANG vazio, C, POSIX e um idioma não instalado)
export LANG=C.UTF-8
export DISPLAY=:99
Xvfb :99 -screen 0 1280x800x24 >/dev/null 2>&1 &
XV=$!
sleep 1
export XDG_SESSION_TYPE=x11 XDG_CURRENT_DESKTOP=GNOME
rm -rf /root/profile-smoke /root/smoke-out && mkdir -p /root/smoke-out /out/smoke
MAIL_ENV=()
LIMIT=900 # 1.7: a etapa da conta escondida de verdade soma uns 4 min
if [ -n "${MAIL_HOST:-}" ]; then
  [ -n "${MAIL_PASSWORD:-}" ] || { echo "MAIL_HOST sem MAIL_PASSWORD (senha de teste da ana@palette.test)" >&2; kill $XV; exit 64; }
  # PALETTE_MAIL_BATCH_CHUNK=2: o lote da seleção em pedaços de 2 (a etapa "seleção" confere 3 move para 5 mensagens);
  # PALETTE_SMOKE_SELKEYS=1: a mesma etapa pede Ctrl+A e Ctrl+Z reais (abaixo, pelo xdotool) e a "larguras", T e Esc
  MAIL_ENV=(PALETTE_SMOKE_MAIL="$MAIL_HOST:${MAIL_PORTS:-993:143:465:587}" PALETTE_SMOKE_MAIL_PASSWORD="$MAIL_PASSWORD" PALETTE_SCHEDULE_MIN_MS=10000 PALETTE_MAIL_BATCH_CHUNK=2 PALETTE_SMOKE_SELKEYS=1)
  [ -n "${MAIL_FAKE_SAFESTORAGE:-}" ] && MAIL_ENV+=(PALETTE_MAIL_FAKE_SAFESTORAGE=1)
  [ -n "${MAIL_ONLY:-}" ] && MAIL_ENV+=(PALETTE_SMOKE_ONLY=mail)
  LIMIT=1200
fi
if [ -n "${MAIL_ONLY:-}" ] && [ -n "${MAIL_HOST:-}" ]; then
  mkdir -p /root/profile-smoke # perfil vazio: a conta de e-mail nasce pelo formulário e nada carrega o WhatsApp Web
  CLIPBOARD=()
else
  cp -r /root/profile /root/profile-smoke
  # Corretor como num perfil novo (1.7.0): sem a lista de idiomas que a imagem semeia, o padrão (só pt-BR) vem da Store
  python3 - /root/profile-smoke/palette.json <<'PY'
import json, sys
data = json.load(open(sys.argv[1], encoding='utf-8'))
(data.get('settings') or {}).pop('spellLanguages', None)
json.dump(data, open(sys.argv[1], 'w', encoding='utf-8'))
PY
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
if [ -n "${MAIL_HOST:-}" ]; then
  # Seleção do e-mail (1.7): quando o smoke avisa (sel-keys-a, sel-keys-z), Ctrl+A e depois Ctrl+Z saem de fora do app,
  # pelo X (xdotool), na janela do Palette (o foco do teclado já está na lista da tela de e-mail)
  (
    press() {
      for _ in $(seq 1 1700); do [ -f "/root/smoke-out/$1" ] && break; sleep 0.5; done
      [ -f "/root/smoke-out/$1" ] || return 1
      sleep 0.5
      WID=$(xdotool search --onlyvisible --name '^Palette$' | head -1)
      echo "$1: janela $WID" >> /root/smoke-out/xdotool-sel.log
      [ -n "$WID" ] && xdotool windowfocus --sync "$WID" >> /root/smoke-out/xdotool-sel.log 2>&1
      sleep 0.3
      xdotool key --clearmodifiers "$2" >> /root/smoke-out/xdotool-sel.log 2>&1
      echo "$1: $2 enviado" >> /root/smoke-out/xdotool-sel.log
    }
    press sel-keys-a ctrl+a && press sel-keys-z ctrl+z
    # 1.8: T e Esc com o foco no texto do e-mail (a etapa "larguras" clica nele antes de cada marca)
    press body-key-t t && press body-key-esc Escape
    # 1.9: arrastar arquivos de verdade (etapa "arrastar" do smoke). Cada arquivo drop-N traz os gestos, um por linha:
    # "origem X Y" + "arquivo <caminho>"… (a janelinha GTK drag-source.py), "vai X Y", "aperta", "solta", "fecha" (tira a
    # origem) e "fim". Feito, cria drop-N.ok
    OUT=/root/smoke-out; LOG=$OUT/xdotool-drop.log; SRC=; END=; OX=; OY=; FILES=()
    origin() { [ -n "$OX" ] || return 0; [ -n "$SRC" ] && kill "$SRC" 2>/dev/null; python3 /drag-source.py "$OX" "$OY" "${FILES[@]}" >> $LOG 2>&1 & SRC=$!; OX=; FILES=(); sleep 1.5; }
    for N in $(seq 1 99); do
      for _ in $(seq 1 3400); do [ -f "$OUT/drop-$N" ] && break; sleep 0.1; done
      [ -f "$OUT/drop-$N" ] || break
      echo "drop-$N $(date +%T) $(grep -v ^arquivo "$OUT/drop-$N" | tr '\n' ';')" >> $LOG
      while IFS= read -r LINE; do
        [ "${LINE%% *}" = arquivo ] || origin
        case "$LINE" in
          "origem "*) read -r _ OX OY <<< "$LINE" ;;
          "arquivo "*) FILES+=("${LINE#arquivo }") ;;
          "vai "*) read -r _ X Y <<< "$LINE"; xdotool mousemove "$X" "$Y"; sleep 0.2 ;;
          aperta) xdotool mousedown 1; sleep 0.2 ;;
          solta) xdotool mouseup 1; sleep 0.3 ;;
          fecha) [ -n "$SRC" ] && kill "$SRC" 2>/dev/null; SRC=; sleep 0.3 ;;
          fim) END=1 ;;
        esac
      done < "$OUT/drop-$N"
      touch "$OUT/drop-$N.ok"
      [ -n "$END" ] && break
    done
    [ -n "$SRC" ] && kill "$SRC" 2>/dev/null
  ) &
fi
timeout "$LIMIT" dbus-run-session -- env PALETTE_SMOKE=/root/smoke-out "${CLIPBOARD[@]}" "${MAIL_ENV[@]}" PALETTE_STUCK_MS=45000 PALETTE_MEM_LOG_MS=30000 PALETTE_HIDE_AFTER_MS=8000 PALETTE_USER_DATA=/root/profile-smoke /opt/Palette/palette --no-sandbox --disable-gpu --disable-dev-shm-usage > /root/smoke-out/app.log 2>&1
APP_EXIT=$?
echo "exit=$APP_EXIT"
FAIL=0
[ "$APP_EXIT" -eq 0 ] || FAIL=1
cp -r /root/smoke-out/. /out/smoke/
cp /root/profile-smoke/palette.json /out/smoke/profile-after.json 2>/dev/null
cp /root/profile-smoke/calls.log /out/smoke/calls.log 2>/dev/null # diagnóstico (perfil de teste: contas e servidor de teste)
cp /root/profile-smoke/chromium.log /out/smoke/chromium.log 2>/dev/null
# O app caiu (128 + sinal): o fim do registro do Chromium diz onde
if [ "$APP_EXIT" -gt 128 ]; then echo "=== o app caiu ==="; tail -15 /root/profile-smoke/chromium.log 2>/dev/null | cut -c1-300; fi
kill $XV 2>/dev/null
echo "=== seletor ==="; grep -E "seletor|picker" /root/smoke-out/app.log | head -20
# App (1.7): memória, conta escondida de verdade e corretor — a lista do que é obrigatório vem do smoke.json
# (info.required, a mesma que o scripts/summary-app.js lê no Mac); parte que falta, ausente ou false reprova.
# Com MAIL_ONLY não há parte do app (só o e-mail roda).
if [ -z "${MAIL_ONLY:-}" ] || [ -z "${MAIL_HOST:-}" ]; then
python3 - /root/smoke-out/smoke.json <<'APP_SUMMARY' || FAIL=1
import json, sys
try:
    info = json.load(open(sys.argv[1], encoding='utf-8'))
except Exception as e:
    print(f'=== FALTOU smoke.json: {e}')
    sys.exit(2)
required = info.get('required')
if not isinstance(required, dict):
    print('smoke.json sem a lista do que é obrigatório (info.required): é de antes da 1.7.0, só do e-mail, ou o runSmoke nem começou')
    sys.exit(2)
bad_any = False
for part, wanted in required.items():
    if not isinstance(wanted, list):
        print(f'=== {part}: lista inválida no smoke.json')
        bad_any = True
        continue
    data = info.get(part)
    if not wanted:
        platform = f" ({data.get('platform')})" if isinstance(data, dict) and data.get('platform') else ''
        print(f'=== {part}: não se aplica{platform}')
        continue
    if not isinstance(data, dict):
        print(f'=== FALTOU {part} (a etapa não rodou ou não gravou)')
        bad_any = True
        continue
    checks = data.get('checks') if isinstance(data.get('checks'), dict) else {}
    absent = [k for k in wanted if k not in checks]
    failed = [k for k, v in checks.items() if not v]
    total = len(set(wanted) | set(checks))
    line = f'=== {part}: {total - len(absent) - len(failed)} de {total} conferências ok'
    if failed:
        line += ' — FALHOU ' + ', '.join(failed)
    if absent:
        line += ' — AUSENTE ' + ', '.join(absent)
    print(line)
    if data.get('erro'):
        print('  ERRO: ' + str(data['erro']).splitlines()[0])
    if failed or absent or (data.get('erro') and not failed and not absent):
        bad_any = True
sys.exit(1 if bad_any else 0)
APP_SUMMARY
fi
if [ -n "${MAIL_HOST:-}" ]; then
  echo "=== e-mail ==="
  # A lista REQUIRED é a do scripts/mail-test/summary.js (montado em /summary.js): as declarações `const NOME = [...]`
  # com strings e `...OUTRA` são lidas aqui; sem ele, falta a lista e o resumo reprova
python3 - /root/smoke-out/smoke.json "${SUMMARY_JS:-/summary.js}" <<'MAIL_SUMMARY' || FAIL=1
import json, re, sys
try:
    info = json.load(open(sys.argv[1], encoding='utf-8'))
except Exception as e:
    print(f'sem smoke.json: {e}')
    sys.exit(2)
mail = info.get('mail') or {}
checks = mail.get('checks') if isinstance(mail.get('checks'), dict) else None
if checks is None:
    print('smoke.json sem a parte do e-mail (o runSmoke chamou o smokeMail? MAIL_HOST estava definido?)')
    if mail.get('errors'):
        print('erros: ' + json.dumps(mail['errors'], ensure_ascii=False))
    if mail.get('erro'):
        print('o smokeMail lançou: ' + str(mail['erro']).splitlines()[0])
    sys.exit(2)
required = None
try:
    source = open(sys.argv[2], encoding='utf-8').read()
    decls = dict(re.findall(r'^const ([A-Z_]+) = \[(.*?)\];', source, re.M | re.S))
    def expand(name, depth=0):
        if depth > 10 or name not in decls:
            raise ValueError(f'lista {name} não encontrada')
        out = []
        for item in [x.strip() for x in decls[name].split(',') if x.strip()]:
            if item.startswith('...'):
                out += expand(item[3:], depth + 1)
            elif re.fullmatch(r"'[^'\\]*'|\"[^\"\\]*\"", item):
                out.append(item[1:-1])
            else:
                raise ValueError(f'item que não entendi em {name}: {item[:40]}')
        return out
    required = expand('REQUIRED')
except Exception as e:
    print(f'FALTOU a lista REQUIRED do e-mail ({sys.argv[2]}: {e}) — monte scripts/mail-test/summary.js em /summary.js')
failed = [k for k, v in checks.items() if not v]
missing = [k for k in (required or []) if k not in checks]
errors = list((mail.get('errors') or {}).items())
print(f'{len(checks) - len(failed)} de {len(checks)} conferências ok' + (f', {len(missing)} ausente(s)' if missing else '') + (f', {len(errors)} etapa(s) com erro' if errors else ''))
for key in failed:
    detail = json.dumps((mail.get('details') or {}).get(key), ensure_ascii=False)
    print(f'  FALHOU {key}' + (f' — {detail[:160]}' if detail != 'null' else ''))
for key in missing:
    print(f'  AUSENTE {key} (a etapa não gravou a conferência)')
for step, message in errors:
    print(f'  ERRO na etapa "{step}": {message}')
if mail.get('erro'):
    print('  ERRO no smokeMail: ' + str(mail['erro']).splitlines()[0])
sys.exit(1 if failed or missing or errors or mail.get('erro') or required is None else 0)
MAIL_SUMMARY
fi
echo "resumo: $([ "$FAIL" -eq 0 ] && echo ok || echo FALHOU)"
exit $FAIL
