#!/usr/bin/env python3
"""Semeia a Entrada da ana@palette.test: 120 mensagens de enchimento (paginação) e depois as fixtures/*.eml.

Roda dentro do contêiner (palette-mail-reset), com o Dovecot no ar e a caixa vazia. A ordem fixa dá UIDs
previsíveis: enchimento = 1..120 (1 em cada 4 não lida), fixtures = 121.. na ordem do manifest.json.
"""
import email.utils
import json
import os
import subprocess
from datetime import datetime, timedelta, timezone

FIXTURES = '/opt/palette-mail/fixtures'


def save(user, raw):
    subprocess.run(['doveadm', 'save', '-u', user, '-m', 'INBOX'], input=raw, check=True)


def filler(n, subject_format):
    when = datetime(2026, 11, 1, 8, 0, tzinfo=timezone(timedelta(hours=-3))) + timedelta(hours=3 * n)
    subject = subject_format.format(n=n)
    return (
        f'From: "Remetente {n:03d}" <remetente{n:03d}@exemplo.com.br>\n'
        'To: "Ana Teste" <ana@palette.test>\n'
        f'Subject: {subject}\n'
        f'Date: {email.utils.format_datetime(when)}\n'
        f'Message-ID: <enchimento.{n:03d}@palette.test>\n'
        'MIME-Version: 1.0\n'
        'Content-Type: text/plain; charset=utf-8\n'
        'Content-Transfer-Encoding: 8bit\n'
        '\n'
        f'Mensagem {n:03d} para testar a paginação da lista.\n'
    ).encode('utf-8')


def main():
    with open(os.path.join(FIXTURES, 'manifest.json'), encoding='utf-8') as f:
        manifest = json.load(f)
    user = manifest['user']
    count = manifest['fillers']['count']
    every = manifest['fillers']['unseenEvery']
    seen = []
    uid = 0
    for n in range(1, count + 1):
        save(user, filler(n, manifest['fillers']['subject']))
        uid += 1
        if n % every:
            seen.append(uid)
    for fixture in manifest['fixtures']:
        with open(os.path.join(FIXTURES, fixture['file']), 'rb') as f:
            save(user, f.read())
        uid += 1
        if fixture['seen']:
            seen.append(uid)
    subprocess.run(['doveadm', 'flags', 'add', '-u', user, '\\Seen', 'mailbox', 'INBOX', 'uid', ','.join(map(str, seen))], check=True)
    print(f'semeadas {uid} mensagens em {user} (lidas: {len(seen)}, não lidas: {uid - len(seen)})', flush=True)


if __name__ == '__main__':
    main()
