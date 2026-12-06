#!/usr/bin/env python3
"""SMTP do servidor de e-mail de teste do Palette (aiosmtpd).

- 465: TLS direto; 587: STARTTLS obrigatório. Nos dois, AUTH PLAIN/LOGIN obrigatório (só depois do TLS), contra
  os usuários de /etc/palette-mail/test-users.json (os mesmos do Dovecot).
- Destinatário @palette.test que existe: entrega no Maildir/new dele (dono vmail, o IDLE do Dovecot percebe).
  @palette.test que não existe: 550. Outros domínios: aceitos, mas NUNCA retransmitidos (só ficam no /srv/outbox).
- Tudo que chega também é copiado para /srv/outbox (<n>.eml + <n>.json com o envelope).
"""
import asyncio
import hmac
import itertools
import json
import logging
import os
import signal
import ssl
import time
import warnings
from email.utils import formatdate

from aiosmtpd.smtp import SMTP, AuthResult, LoginPassword

HOSTNAME = 'mail.palette.test'
CONFIG = '/etc/palette-mail/test-users.json'
CERT = '/etc/palette-mail/cert.pem'
KEY = '/etc/palette-mail/key.pem'
MAIL_ROOT = '/srv/mail'
OUTBOX = '/srv/outbox'
VMAIL = 5000  # uid e gid do usuário vmail (Dockerfile)
MAX_SIZE = 60 * 1024 * 1024

with open(CONFIG, encoding='utf-8') as f:
    _config = json.load(f)
DOMAIN = _config['domain']
USERS = {u['email'].lower(): u['password'] for u in _config['users']}
_counter = itertools.count(1)
log = logging.getLogger('palette-smtpd')


def authenticator(server, session, envelope, mechanism, auth_data):
    if not isinstance(auth_data, LoginPassword):
        return AuthResult(success=False, handled=False)
    login = auth_data.login.decode('utf-8', 'replace').lower()
    password = auth_data.password.decode('utf-8', 'replace')
    expected = USERS.get(login)
    ok = expected is not None and hmac.compare_digest(expected.encode(), password.encode())
    log.info('auth %s mecanismo=%s usuário=%s', 'ok' if ok else 'RECUSADA', mechanism, login)
    return AuthResult(success=ok, handled=False, auth_data=login if ok else None)


def _makedirs(path):
    """Cria as pastas que faltam com dono vmail (o Dovecot roda as caixas como vmail)."""
    missing = []
    while not os.path.isdir(path):
        missing.append(path)
        path = os.path.dirname(path)
    for p in reversed(missing):
        os.mkdir(p, 0o700)
        os.chown(p, VMAIL, VMAIL)


def deliver(address, data):
    local, domain = address.lower().rsplit('@', 1)
    maildir = os.path.join(MAIL_ROOT, domain, local, 'Maildir')
    for sub in ('tmp', 'new', 'cur'):
        _makedirs(os.path.join(maildir, sub))
    name = f'{time.time_ns()}.P{os.getpid()}Q{next(_counter)}.{HOSTNAME}'
    tmp = os.path.join(maildir, 'tmp', name)
    with open(tmp, 'wb') as f:
        f.write(data)
        f.flush()
        os.fsync(f.fileno())
    os.chown(tmp, VMAIL, VMAIL)
    os.chmod(tmp, 0o600)
    os.rename(tmp, os.path.join(maildir, 'new', name))


class Handler:
    async def handle_RCPT(self, server, session, envelope, address, rcpt_options):
        lowered = address.lower()
        if '@' not in lowered:
            return '553 5.1.3 Endereço inválido'
        if lowered.rsplit('@', 1)[1] == DOMAIN and lowered not in USERS:
            return '550 5.1.1 Usuário desconhecido'
        envelope.rcpt_tos.append(address)
        return '250 2.1.5 OK'

    async def handle_DATA(self, server, session, envelope):
        content = envelope.original_content or envelope.content
        if isinstance(content, str):
            content = content.encode('utf-8', 'surrogateescape')
        peer = session.peer[0] if session.peer else '?'
        received = (
            f'Return-Path: <{envelope.mail_from}>\r\n'
            f'Received: from {session.host_name or "desconhecido"} ([{peer}]) by {HOSTNAME} with ESMTPSA; {formatdate(localtime=True)}\r\n'
        ).encode('utf-8', 'replace')
        n = next(_counter)
        stamp = f'{time.time_ns()}-{n}'
        with open(os.path.join(OUTBOX, stamp + '.eml'), 'wb') as f:
            f.write(content)
        with open(os.path.join(OUTBOX, stamp + '.json'), 'w', encoding='utf-8') as f:
            json.dump({'mailFrom': envelope.mail_from, 'rcptTos': envelope.rcpt_tos, 'authUser': getattr(session, 'auth_data', None), 'size': len(content), 'port': server.transport.get_extra_info('sockname')[1]}, f)
        local = [r for r in envelope.rcpt_tos if r.lower().rsplit('@', 1)[1] == DOMAIN]
        for rcpt in local:
            deliver(rcpt, received + f'Delivered-To: {rcpt.lower()}\r\n'.encode() + content)
        log.info('mensagem %s: %d bytes, %d local(is), %d só no outbox', stamp, len(content), len(local), len(envelope.rcpt_tos) - len(local))
        return '250 2.0.0 Entregue'


def tls_context():
    ctx = ssl.create_default_context(ssl.Purpose.CLIENT_AUTH)
    ctx.minimum_version = ssl.TLSVersion.TLSv1_2
    ctx.load_cert_chain(CERT, KEY)
    return ctx


async def main():
    logging.basicConfig(level=logging.INFO, format='smtpd: %(message)s')
    # o aviso de AUTH sem TLS vale para o 465, que é TLS direto (o aiosmtpd só reconhece TLS do STARTTLS)
    logging.getLogger('mail.log').setLevel(logging.ERROR)
    warnings.filterwarnings('ignore', message='Requiring AUTH while not requiring TLS')
    os.makedirs(OUTBOX, exist_ok=True)
    ctx = tls_context()
    handler = Handler()
    common = dict(hostname=HOSTNAME, ident='Palette Mail Test', authenticator=authenticator, auth_required=True, data_size_limit=MAX_SIZE)
    loop = asyncio.get_running_loop()
    # 587: texto puro só até o STARTTLS (sem ele, nada além de EHLO/NOOP/QUIT); AUTH só depois do TLS
    submission = await loop.create_server(lambda: SMTP(handler, tls_context=ctx, require_starttls=True, auth_require_tls=True, **common), host='0.0.0.0', port=587)
    # 465: a conexão já nasce TLS (o aiosmtpd não enxerga TLS implícito para o auth_require_tls, por isso False aqui)
    submissions = await loop.create_server(lambda: SMTP(handler, auth_require_tls=False, **common), host='0.0.0.0', port=465, ssl=ctx)
    log.info('ouvindo 465 (TLS) e 587 (STARTTLS)')
    stop = asyncio.Event()
    for sig in (signal.SIGTERM, signal.SIGINT):
        loop.add_signal_handler(sig, stop.set)
    await stop.wait()
    submission.close()
    submissions.close()


if __name__ == '__main__':
    asyncio.run(main())
