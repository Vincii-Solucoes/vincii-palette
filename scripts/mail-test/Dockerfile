# Servidor de e-mail de TESTE do Palette: Dovecot (IMAP 993 TLS / 143 STARTTLS) + SMTP em Python/aiosmtpd
# (465 TLS / 587 STARTTLS), usuários ana@ e bruno@palette.test com as senhas de teste de test-users.json,
# certificado autoassinado mail.palette.test gerado no build. Ver README.md.
#   docker build -t palette-mail-test scripts/mail-test
FROM ubuntu:24.04
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends dovecot-imapd python3 python3-aiosmtpd openssl \
    && rm -rf /var/lib/apt/lists/*
RUN groupadd -g 5000 vmail && useradd -u 5000 -g vmail -d /srv/mail -M -s /usr/sbin/nologin vmail \
    && install -d -o vmail -g vmail -m 700 /srv/mail && install -d -m 755 /srv/outbox /etc/palette-mail /opt/palette-mail
RUN openssl req -x509 -newkey rsa:2048 -sha256 -nodes -days 3650 -subj "/CN=mail.palette.test" \
      -addext "subjectAltName=DNS:mail.palette.test" -keyout /etc/palette-mail/key.pem -out /etc/palette-mail/cert.pem \
    && chmod 600 /etc/palette-mail/key.pem
COPY test-users.json /etc/palette-mail/test-users.json
COPY dovecot.conf /etc/dovecot/dovecot.conf
COPY users.py seed.py smtpd.py /opt/palette-mail/
COPY fixtures/ /opt/palette-mail/fixtures/
COPY reset.sh /usr/local/bin/palette-mail-reset
COPY entrypoint.sh /usr/local/bin/palette-mail-entrypoint
RUN chmod 755 /usr/local/bin/palette-mail-reset /usr/local/bin/palette-mail-entrypoint \
    && python3 /opt/palette-mail/users.py /etc/palette-mail/test-users.json > /etc/dovecot/users \
    && chown root:dovecot /etc/dovecot/users && chmod 640 /etc/dovecot/users
EXPOSE 143 993 465 587
CMD ["/usr/local/bin/palette-mail-entrypoint"]
