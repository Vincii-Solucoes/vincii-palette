#!/usr/bin/env python3
"""Confere o servidor de e-mail de teste por fora (imaplib/smtplib), como um cliente qualquer:
login, LIST com SPECIAL-USE, SELECT/STATUS da Entrada, STARTTLS em 143 e 587, AUTH, envio ana→ana entregue na
Entrada e IDLE vendo a mensagem nova. Volta as caixas ao estado semeado no começo e no fim (docker exec).

    python3 scripts/mail-test/check-server.py            # contêiner palette-mail em 127.0.0.1:1993/1143/1465/1587
    MAIL_CONTAINER=outro PALETTE_SMOKE_MAIL=host:993:143:465:587 python3 scripts/mail-test/check-server.py

O TLS é verificado contra o próprio certificado do contêiner (lido com docker exec) e pela impressão SHA-256 —
o nome não bate com 127.0.0.1, então só o nome deixa de ser conferido. Sem docker, cai num contexto sem
verificação (SÓ para este servidor de teste local).
"""
import hashlib
import imaplib
import json
import os
import re
import smtplib
import ssl
import subprocess
import sys
import time
from email.message import EmailMessage

HERE = os.path.dirname(os.path.abspath(__file__))
CONTAINER = os.environ.get('MAIL_CONTAINER', 'palette-mail')
HOST, IMAPS, IMAP, SMTPS, SUBMISSION = (os.environ.get('PALETTE_SMOKE_MAIL') or '127.0.0.1:1993:1143:1465:1587').split(':')
with open(os.path.join(HERE, 'test-users.json'), encoding='utf-8') as f:
    USERS = {u['email']: u['password'] for u in json.load(f)['users']}
with open(os.path.join(HERE, 'fixtures', 'manifest.json'), encoding='utf-8') as f:
    MANIFEST = json.load(f)
ANA, BRUNO = 'ana@palette.test', 'bruno@palette.test'
failures = []


def check(name, ok, detail=''):
    print(('PASS ' if ok else 'FAIL ') + name + (f' — {detail}' if detail else ''), flush=True)
    if not ok:
        failures.append(name)
    return ok


def docker(*args):
    return subprocess.run(['docker', 'exec', CONTAINER, *args], capture_output=True, text=True, timeout=60)


def tls_context():
    try:
        pem = docker('cat', '/etc/palette-mail/cert.pem')
        if pem.returncode == 0 and 'BEGIN CERTIFICATE' in pem.stdout:
            ctx = ssl.create_default_context(cadata=pem.stdout)
            ctx.check_hostname = False  # o nome é mail.palette.test; a cadeia e a impressão continuam conferidas
            der = ssl.PEM_cert_to_DER_cert(pem.stdout)
            return ctx, hashlib.sha256(der).hexdigest()
    except (OSError, subprocess.SubprocessError):
        pass
    print('AVISO: sem docker exec; TLS sem verificação, só para este servidor de teste', flush=True)
    return ssl._create_unverified_context(), None  # noqa: SLF001 — só no servidor de teste local


CTX, FINGERPRINT = tls_context()


def fingerprint_ok(sock):
    return FINGERPRINT is None or hashlib.sha256(sock.getpeercert(binary_form=True)).hexdigest() == FINGERPRINT


def reset(label):
    try:
        out = docker('palette-mail-reset')
        check(f'reset ({label})', out.returncode == 0, out.stdout.strip().splitlines()[-1] if out.stdout.strip() else out.stderr.strip()[-200:])
    except (OSError, subprocess.SubprocessError) as e:
        check(f'reset ({label})', False, str(e))


def imap_checks():
    imap = imaplib.IMAP4_SSL(HOST, int(IMAPS), ssl_context=CTX, timeout=20)
    check('993: certificado fixado', fingerprint_ok(imap.sock))
    try:
        imap.login(ANA, 'senha-errada')
        check('993: senha errada recusada', False)
    except imaplib.IMAP4.error as e:
        check('993: senha errada recusada', 'AUTHENTICATIONFAILED' in str(e) or 'failed' in str(e).lower(), str(e)[:80])
    imap = imaplib.IMAP4_SSL(HOST, int(IMAPS), ssl_context=CTX, timeout=20)
    typ, _ = imap.login(ANA, USERS[ANA])
    check('993: login da ana', typ == 'OK')
    typ, data = imap.capability()  # o imaplib não relê as capabilities que mudam depois do login
    caps = set(data[0].decode().upper().split())
    needed = {'IDLE', 'SPECIAL-USE', 'MOVE', 'UIDPLUS', 'LIST-STATUS', 'CONDSTORE'}
    check('993: capabilities', needed <= caps, ' '.join(sorted(needed - caps)) or 'IDLE SPECIAL-USE MOVE UIDPLUS LIST-STATUS CONDSTORE')
    typ, lines = imap.list('""', '*')
    listed = {}
    for raw in lines:
        m = re.match(rb'\((?P<flags>[^)]*)\) "(?P<delim>[^"]*)" "?(?P<name>[^"]*)"?', raw)
        if m:
            listed[m['name'].decode()] = (m['flags'].decode(), m['delim'].decode())
    specials = {name: next((f for f in flags.split() if f in ('\\Sent', '\\Drafts', '\\Trash', '\\Junk', '\\Archive')), None) for name, (flags, _) in listed.items()}
    expected = {name: '\\' + kind.capitalize() for name, kind in MANIFEST['folders']['special'].items()}
    check('LIST: pastas especiais com SPECIAL-USE', all(specials.get(name) == flag for name, flag in expected.items()), json.dumps(specials))
    check('LIST: separador "/" e Clientes/2026', all(d == '/' for _, d in listed.values()) and 'Clientes/2026' in listed, ', '.join(sorted(listed)))
    typ, data = imap.select('INBOX')
    exists = int(data[0])
    check('SELECT INBOX: total semeado', exists == MANIFEST['inbox']['total'], f'{exists} mensagens')
    typ, data = imap.status('INBOX', '(UNSEEN MESSAGES)')
    unseen = int(re.search(rb'UNSEEN (\d+)', data[0]).group(1))
    check('STATUS INBOX: não lidas semeadas', unseen == MANIFEST['inbox']['unseen'], f'{unseen} não lidas')
    subjects = []
    for fixture in MANIFEST['fixtures']:
        typ, data = imap.uid('SEARCH', 'HEADER', 'Message-ID', fixture['messageId'])
        subjects.append(bool(data[0].split()))
    check('fixtures na Entrada', all(subjects))
    imap.logout()

    plain = imaplib.IMAP4(HOST, int(IMAP), timeout=20)
    check('143: LOGINDISABLED antes do STARTTLS', 'LOGINDISABLED' in plain.capabilities and 'STARTTLS' in plain.capabilities)
    plain.starttls(ssl_context=CTX)
    check('143: STARTTLS com o certificado fixado', fingerprint_ok(plain.sock))
    typ, _ = plain.login(BRUNO, USERS[BRUNO])
    check('143: login do bruno depois do STARTTLS', typ == 'OK')
    plain.logout()


def smtp_checks():
    s = smtplib.SMTP(HOST, int(SUBMISSION), timeout=20)
    s.ehlo('teste.local')
    check('587: STARTTLS anunciado e sem AUTH antes do TLS', s.has_extn('starttls') and not s.has_extn('auth'))
    code, _ = s.mail(ANA)
    check('587: MAIL antes do STARTTLS recusado', code == 530, str(code))
    s.rset()
    s.starttls(context=CTX)
    check('587: STARTTLS com o certificado fixado', fingerprint_ok(s.sock))
    s.ehlo('teste.local')
    auth = s.esmtp_features.get('auth', '')
    check('587: AUTH PLAIN e LOGIN depois do TLS', 'PLAIN' in auth and 'LOGIN' in auth, auth)
    try:
        s.login(ANA, 'senha-errada')
        check('587: senha errada recusada', False)
    except smtplib.SMTPAuthenticationError as e:
        check('587: senha errada recusada', e.smtp_code == 535, str(e.smtp_code))
    s.quit()
    s = smtplib.SMTP_SSL(HOST, int(SMTPS), context=CTX, timeout=20)
    check('465: TLS direto com o certificado fixado', fingerprint_ok(s.sock))
    s.ehlo('teste.local')
    s.login(BRUNO, USERS[BRUNO])
    try:
        s.sendmail(BRUNO, ['ninguem@palette.test'], 'Subject: x\r\n\r\nx\r\n')
        check('465: destinatário local inexistente recusado', False)
    except smtplib.SMTPRecipientsRefused:
        check('465: destinatário local inexistente recusado', True)
    s.quit()


def send(port, implicit, user, to, subject):
    msg = EmailMessage()
    msg['From'] = user
    msg['To'] = to
    msg['Subject'] = subject
    msg.set_content('Mensagem do check-server.py.\n')
    if implicit:
        s = smtplib.SMTP_SSL(HOST, int(port), context=CTX, timeout=20)
    else:
        s = smtplib.SMTP(HOST, int(port), timeout=20)
        s.starttls(context=CTX)
    s.login(user, USERS[user])
    s.send_message(msg)
    s.quit()


def idle_checks():
    imap = imaplib.IMAP4_SSL(HOST, int(IMAPS), ssl_context=CTX, timeout=20)
    imap.login(ANA, USERS[ANA])
    typ, data = imap.select('INBOX')
    before = int(data[0])
    subject = f'check-server IDLE {int(time.time())}'
    seen_exists = None
    started = time.time()
    with imap.idle(duration=20) as idler:
        send(SUBMISSION, False, ANA, ANA, subject)  # 587 + STARTTLS
        for typ, data in idler:
            if typ == 'EXISTS':
                seen_exists = int(data[0])
                break
    check('IDLE: EXISTS da mensagem enviada ana→ana (587)', seen_exists == before + 1, f'{seen_exists} em {time.time() - started:.1f} s')
    typ, data = imap.uid('SEARCH', 'SUBJECT', f'"{subject}"')
    check('envio 587 entregue na Entrada', len(data[0].split()) == 1)
    send(SMTPS, True, ANA, ANA, subject + ' 465')  # 465 TLS direto
    found = False
    for _ in range(20):
        imap.noop()
        typ, data = imap.uid('SEARCH', 'SUBJECT', f'"{subject} 465"')
        if data[0].split():
            found = True
            break
        time.sleep(0.5)
    check('envio 465 entregue na Entrada', found)
    imap.logout()
    try:
        out = docker('sh', '-c', 'ls /srv/outbox/*.eml | wc -l; stat -c %U /srv/mail/palette.test/ana/Maildir/cur/* | sort -u')
        lines = out.stdout.split()
        check('cópia no /srv/outbox e arquivos do Maildir com dono vmail', out.returncode == 0 and lines[0] == '2' and lines[1:] == ['vmail'], ' '.join(lines))
    except (OSError, subprocess.SubprocessError) as e:
        check('cópia no /srv/outbox', False, str(e))


def main():
    reset('início')
    for step in (imap_checks, smtp_checks, idle_checks):
        try:
            step()
        except Exception as e:  # noqa: BLE001 — um passo quebrado não esconde os outros
            check(step.__name__, False, f'{type(e).__name__}: {e}')
    if '--keep-state' not in sys.argv:
        reset('fim')
    print(f'\n{"OK" if not failures else "FALHOU"}: {len(failures)} falha(s)' + (': ' + '; '.join(failures) if failures else ''))
    sys.exit(1 if failures else 0)


if __name__ == '__main__':
    main()
