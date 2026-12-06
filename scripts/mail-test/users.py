#!/usr/bin/env python3
"""Gera /etc/dovecot/users (passwd-file) a partir de test-users.json, com as senhas de teste em SHA512-CRYPT.

Roda no build da imagem: python3 users.py /etc/palette-mail/test-users.json > /etc/dovecot/users
"""
import json
import subprocess
import sys


def main():
    with open(sys.argv[1], encoding='utf-8') as f:
        users = json.load(f)['users']
    for user in users:
        hashed = subprocess.run(['doveadm', 'pw', '-s', 'SHA512-CRYPT', '-p', user['password']], check=True, capture_output=True, text=True).stdout.strip()
        # usuário:senha:uid:gid:gecos:home:shell:extra — uid, gid e home vêm do default_fields do userdb
        print(f"{user['email'].lower()}:{hashed}::::::")


if __name__ == '__main__':
    main()
