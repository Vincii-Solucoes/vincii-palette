#!/usr/bin/env python3
"""Semeia a caixa da ana@palette.test: na Entrada, 120 mensagens de enchimento (paginação) e depois as fixtures/*.eml;
nas pastas comuns do manifest (folders.seeded: Clientes/2026, Orçamentos, P&D, "Recibos & Notas/2026" com a mãe
implícita, [Projetos]), algumas mensagens curtas, a 1ª de cada pasta não lida.

Roda dentro do contêiner (palette-mail-reset), com o Dovecot no ar e a caixa vazia. A ordem fixa dá UIDs
previsíveis: enchimento = 1..120 (1 em cada 4 não lida), fixtures = 121.. na ordem do manifest.json.
"""
import email.utils
import json
import os
import subprocess
from datetime import datetime, timedelta, timezone

FIXTURES = '/opt/palette-mail/fixtures'


def save(user, raw, mailbox='INBOX'):
    subprocess.run(['doveadm', 'save', '-u', user, '-m', mailbox], input=raw, check=True)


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


def folder_message(key, n, path):
    when = datetime(2026, 11, 20, 9, 0, tzinfo=timezone(timedelta(hours=-3))) + timedelta(hours=n)
    return (
        f'From: "Cliente {n:02d}" <cliente{n:02d}@exemplo.com.br>\n'
        'To: "Ana Teste" <ana@palette.test>\n'
        f'Subject: Mensagem semeada {key} {n:02d}\n'
        f'Date: {email.utils.format_datetime(when)}\n'
        f'Message-ID: <pasta.{key}.{n:02d}@palette.test>\n'
        'MIME-Version: 1.0\n'
        'Content-Type: text/plain; charset=utf-8\n'
        'Content-Transfer-Encoding: 8bit\n'
        '\n'
        f'Mensagem {n:02d} da pasta {path}.\n'
    ).encode('utf-8')


def seed_folders(user, folders):
    """Cria (e assina) as pastas comuns que faltam e põe count mensagens em cada; a 1ª fica não lida."""
    listed = subprocess.run(['doveadm', 'mailbox', 'list', '-u', user], check=True, capture_output=True, text=True).stdout.splitlines()
    for folder in folders:
        path = folder['path']
        if path not in listed:
            subprocess.run(['doveadm', 'mailbox', 'create', '-u', user, '-s', path], check=True)
        for n in range(1, folder['count'] + 1):
            save(user, folder_message(folder['key'], n, path), path)
        unseen = folder.get('unseen', 0)
        seen = list(range(unseen + 1, folder['count'] + 1))
        if seen:
            subprocess.run(['doveadm', 'flags', 'add', '-u', user, '\\Seen', 'mailbox', path, 'uid', ','.join(map(str, seen))], check=True)
    total = sum(f['count'] for f in folders)
    print(f'semeadas {total} mensagens em {len(folders)} pastas comuns de {user}', flush=True)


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
    seed_folders(user, manifest.get('folders', {}).get('seeded', []))


if __name__ == '__main__':
    main()
