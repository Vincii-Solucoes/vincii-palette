#!/bin/bash
# palette-mail-reset: volta as caixas do servidor de teste ao estado semeado (Entrada da ana com as fixtures e as
# 120 mensagens de enchimento; pastas especiais vazias; Clientes/2026 em todos; na ana, as pastas comuns do manifest
# com mensagens — Clientes/2026, Orçamentos, P&D, "Recibos & Notas/2026" e [Projetos]) e esvazia o /srv/outbox.
# Derruba antes as sessões IMAP abertas: rode com o Palette e os testes parados.
#   docker exec palette-mail palette-mail-reset
set -euo pipefail
USERS=$(python3 -c 'import json; print(" ".join(u["email"].lower() for u in json.load(open("/etc/palette-mail/test-users.json"))["users"]))')
for user in $USERS; do doveadm kick "$user" >/dev/null 2>&1 || true; done
sleep 0.3
rm -rf /srv/mail/palette.test
find /srv/outbox -mindepth 1 -delete
install -d -o vmail -g vmail -m 700 /srv/mail /srv/mail/palette.test
for user in $USERS; do
  doveadm mailbox create -u "$user" -s 'Clientes/2026'
  doveadm mailbox list -u "$user" >/dev/null # cria e assina as especiais (auto = subscribe)
done
python3 /opt/palette-mail/seed.py
doveadm mailbox status -u ana@palette.test 'messages unseen uidnext' INBOX
