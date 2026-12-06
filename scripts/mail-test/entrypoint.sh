#!/bin/bash
# Sobe o Dovecot (993/143) e o SMTP de teste (465/587), semeia as caixas e escreve READY quando tudo responde.
set -uo pipefail
dovecot -F &
DOVECOT=$!
python3 -u /opt/palette-mail/smtpd.py &
SMTPD=$!
trap 'kill -TERM "$DOVECOT" "$SMTPD" 2>/dev/null; wait; exit 0' TERM INT
for port in 993 143 465 587; do
  for _ in $(seq 1 100); do (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null && break; sleep 0.1; done
done
if ! palette-mail-reset; then
  echo "FALHOU ao semear as caixas" >&2
  kill -TERM "$DOVECOT" "$SMTPD" 2>/dev/null
  exit 1
fi
echo "impressão SHA-256 do certificado: $(openssl x509 -in /etc/palette-mail/cert.pem -noout -fingerprint -sha256 | cut -d= -f2)"
echo READY
wait -n
echo "um dos serviços saiu" >&2
kill -TERM "$DOVECOT" "$SMTPD" 2>/dev/null
exit 1
