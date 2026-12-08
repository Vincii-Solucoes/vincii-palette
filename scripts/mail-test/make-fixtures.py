#!/usr/bin/env python3
"""Gera as mensagens de teste (fixtures/*.eml) e o fixtures/manifest.json do servidor de e-mail de teste.

Rode só quando quiser mudar as mensagens (a saída fica no repositório e o contêiner as copia no build):
    python3 scripts/mail-test/make-fixtures.py

Tudo é determinístico (datas, Message-IDs, limites MIME e arquivos anexos fixos), para que o smoke
(src/main/smoke-mail.js) e o teste do motor (engine-test.js) possam conferir assuntos, tamanhos e contagens.
Se mudar algo aqui, confira as constantes FIXTURES no topo de src/main/smoke-mail.js.
"""
import base64
import json
import os
import quopri
import struct
import zlib

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, 'fixtures')
TRACKER = 'http://127.0.0.1:18080/t/'

# Caminhos do rastreador que podem aparecer depois de "Mostrar imagens" (são imagens) e os que nunca podem aparecer
IMAGE_PATHS = ['img', 'srcset', 'picture', 'background', 'css-url', 'css-style-url', 'poster', 'svg-image', 'input-image']
FORBIDDEN_PATHS = ['refresh', 'stylesheet', 'prefetch', 'preload', 'css-import', 'font', 'script-src', 'script',
                   'svg-script', 'onerror', 'audio', 'iframe', 'object', 'embed', 'form', 'link-click', 'ping']


def png(width, height, pixel):
    """PNG RGB sem compressão especial; pixel(x, y) -> (r, g, b)."""
    rows = b''.join(b'\x00' + b''.join(bytes(pixel(x, y)) for x in range(width)) for y in range(height))

    def chunk(kind, data):
        return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data) & 0xFFFFFFFF)

    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', width, height, 8, 2, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(rows, 9)) + chunk(b'IEND', b'')


def pdf(text):
    """PDF de uma página com uma linha de texto (válido: xref com os deslocamentos reais)."""
    stream = f'BT /F1 18 Tf 24 72 Td ({text}) Tj ET'.encode('ascii')
    objects = [
        b'<< /Type /Catalog /Pages 2 0 R >>',
        b'<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        b'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
        b'<< /Length ' + str(len(stream)).encode() + b' >>\nstream\n' + stream + b'\nendstream',
        b'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ]
    out = bytearray(b'%PDF-1.4\n')
    offsets = []
    for number, body in enumerate(objects, 1):
        offsets.append(len(out))
        out += f'{number} 0 obj\n'.encode() + body + b'\nendobj\n'
    xref = len(out)
    out += f'xref\n0 {len(objects) + 1}\n0000000000 65535 f \n'.encode()
    for offset in offsets:
        out += f'{offset:010d} 00000 n \n'.encode()
    out += f'trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n'.encode()
    return bytes(out)


def b64(data):
    return base64.encodebytes(data).decode('ascii')


def qp(text):
    return quopri.encodestring(text.encode('utf-8')).decode('ascii')


def write(name, content):
    data = content if isinstance(content, bytes) else content.encode('ascii')
    with open(os.path.join(OUT, name), 'wb') as f:
        f.write(data)
    return name


def tracking():
    t = TRACKER
    html = f'''<!DOCTYPE html>
<html><head>
<meta charset="utf-8">
<meta http-equiv="refresh" content="0;url={t}refresh">
<link rel="stylesheet" href="{t}stylesheet">
<link rel="prefetch" href="{t}prefetch">
<link rel="preload" as="image" href="{t}preload">
<link rel="dns-prefetch" href="//rastreio.exemplo.invalid">
<style>
@import url("{t}css-import");
@font-face {{ font-family: Rastreio; src: url("{t}font"); }}
.fundo {{ background-image: url("{t}css-style-url"); font-family: Rastreio, sans-serif; }}
</style>
<script src="{t}script-src"></script>
<script>new Image().src = '{t}script';</script>
</head>
<body>
<h1>Novidades da semana</h1>
<p>Este e-mail tenta avisar o remetente de que foi aberto. Nada abaixo pode carregar sem "Mostrar imagens".</p>
<img src="{t}img" width="1" height="1" alt="">
<img srcset="{t}srcset 2x" alt="">
<picture><source srcset="{t}picture"><img alt="imagem"></picture>
<table background="{t}background"><tr><td>Tabela com fundo</td></tr></table>
<div style="background-image: url('{t}css-url')">Bloco com fundo</div>
<div class="fundo">Bloco com classe</div>
<video poster="{t}poster" width="16" height="16"></video>
<audio src="{t}audio" autoplay></audio>
<iframe src="{t}iframe" width="16" height="16"></iframe>
<object data="{t}object" width="16" height="16"></object>
<embed src="{t}embed" width="16" height="16">
<form action="{t}form" method="post"><input type="image" src="{t}input-image" alt="enviar"><button>Enviar</button></form>
<svg width="16" height="16"><image href="{t}svg-image" width="16" height="16"/><script>fetch('{t}svg-script')</script></svg>
<p><a href="{t}link-click" ping="{t}ping">Saiba mais</a></p>
<img src="x" onerror="fetch('{t}onerror')" alt="">
</body></html>
'''
    text = 'Novidades da semana (versão em texto).\n'
    return write('01-rastreio.eml', f'''From: "Loja Exemplo" <novidades@loja.exemplo.com.br>
To: "Ana Teste" <ana@palette.test>
Subject: Rastreio: teste de privacidade
Date: Mon, 01 Dec 2026 09:00:00 -0300
Message-ID: <rastreio.fixture@palette.test>
MIME-Version: 1.0
Content-Type: multipart/alternative; boundary="alt-rastreio"

--alt-rastreio
Content-Type: text/plain; charset=utf-8
Content-Transfer-Encoding: quoted-printable

{qp(text)}
--alt-rastreio
Content-Type: text/html; charset=utf-8
Content-Transfer-Encoding: quoted-printable

{qp(html)}
--alt-rastreio--
''')


def latin1():
    head = '''From: "Jose da Silva" <jose@exemplo.com.br>
To: ana@palette.test
Subject: Texto antigo sem charset
Date: Mon, 01 Dec 2026 09:30:00 -0300
Message-ID: <latin1.fixture@palette.test>
MIME-Version: 1.0
Content-Type: text/plain
Content-Transfer-Encoding: 8bit

'''
    body = 'Ação, não, coração.\nMensagem de um sistema antigo, em ISO-8859-1 e sem charset no cabeçalho.\n'
    return write('02-latin1.eml', head.encode('ascii') + body.encode('latin-1'))


def attachments():
    logo = png(32, 32, lambda x, y: (0, 201, 177))
    chart = png(64, 40, lambda x, y: (0, 201, 177) if (x // 8) % 2 == 0 and y > 40 - (x // 2) else (240, 244, 246))
    report = pdf('Relatorio Palette')
    html = '<html><body><p>Ol&aacute;, Ana!</p><p>Segue o relat&oacute;rio do m&ecirc;s, com o gr&aacute;fico anexo.</p><p><img src="cid:logo@palette.test" alt="Logo" width="32" height="32"></p></body></html>\n'
    text = 'Olá, Ana!\n\nSegue o relatório do mês, com o gráfico anexo.\n'
    name = write('03-anexos.eml', f'''From: "Carla Mendes" <carla@exemplo.com.br>
To: "Ana Teste" <ana@palette.test>
Cc: "Bruno Teste" <bruno@palette.test>
Subject: =?UTF-8?Q?Relat=C3=B3rio_com_anexos?=
Date: Mon, 01 Dec 2026 10:00:00 -0300
Message-ID: <anexos.fixture@palette.test>
MIME-Version: 1.0
Content-Type: multipart/mixed; boundary="mixed-anexos"

--mixed-anexos
Content-Type: multipart/related; boundary="related-anexos"

--related-anexos
Content-Type: multipart/alternative; boundary="alt-anexos"

--alt-anexos
Content-Type: text/plain; charset=utf-8
Content-Transfer-Encoding: quoted-printable

{qp(text)}
--alt-anexos
Content-Type: text/html; charset=utf-8
Content-Transfer-Encoding: quoted-printable

{qp(html)}
--alt-anexos--

--related-anexos
Content-Type: image/png; name="logo.png"
Content-Transfer-Encoding: base64
Content-ID: <logo@palette.test>
Content-Disposition: inline; filename="logo.png"

{b64(logo)}
--related-anexos--

--mixed-anexos
Content-Type: application/pdf; name="relatorio.pdf"
Content-Transfer-Encoding: base64
Content-Disposition: attachment; filename="relatorio.pdf"

{b64(report)}
--mixed-anexos
Content-Type: image/png; name="grafico.png"
Content-Transfer-Encoding: base64
Content-Disposition: attachment; filename="grafico.png"

{b64(chart)}
--mixed-anexos--
''')
    return name, [
        {'filename': 'relatorio.pdf', 'contentType': 'application/pdf', 'size': len(report)},
        {'filename': 'grafico.png', 'contentType': 'image/png', 'size': len(chart)},
    ], [{'filename': 'logo.png', 'cid': 'logo@palette.test', 'size': len(logo)}]


LINK_BLOCK = 140  # altura (px) de cada bloco de link: o smoke clica no meio do primeiro e do segundo


def deceptive_link():
    style = f'display:block;height:{LINK_BLOCK}px;line-height:{LINK_BLOCK}px;margin:0;padding:0 16px;font:20px Arial,sans-serif;text-decoration:underline'
    html = f'''<!DOCTYPE html>
<html><head><meta charset="utf-8"></head><body style="margin:0;padding:0"><a href="https://golpe.exemplo.net/x" style="{style};background:#ffe9e9;color:#0645ad">https://banco.exemplo.com.br</a><a href="https://www.exemplo.com.br/ok" style="{style};background:#e9f7ef;color:#0645ad">www.exemplo.com.br/ok</a>
<p style="font:14px Arial,sans-serif;padding:16px">Prezado cliente, confirme seus dados no link acima para evitar o bloqueio da conta.</p>
</body></html>
'''
    return write('04-link.eml', f'''From: "Banco Exemplo" <avisos@banco.exemplo.com.br>
To: ana@palette.test
Subject: =?UTF-8?Q?Confirme_seus_dados_banc=C3=A1rios?=
Date: Mon, 01 Dec 2026 11:00:00 -0300
Message-ID: <link.fixture@palette.test>
MIME-Version: 1.0
Content-Type: text/html; charset=utf-8
Content-Transfer-Encoding: quoted-printable

{qp(html)}''')


# Pastas comuns semeadas na caixa da ana (seed.py): count mensagens cada, a 1ª não lida
SEEDED_FOLDERS = [
    {'path': 'Clientes/2026', 'key': 'clientes', 'count': 3, 'unseen': 1},
    {'path': 'Orçamentos', 'key': 'orcamentos', 'count': 2, 'unseen': 1},
    {'path': 'P&D', 'key': 'pd', 'count': 2, 'unseen': 1},
    {'path': 'Recibos & Notas/2026', 'key': 'recibos', 'count': 2, 'unseen': 1},
    {'path': '[Projetos]', 'key': 'projetos', 'count': 1, 'unseen': 1},
]


def main():
    os.makedirs(OUT, exist_ok=True)
    for old in os.listdir(OUT):
        if old.endswith('.eml'):
            os.remove(os.path.join(OUT, old))
    attach_file, attach_list, inline_list = attachments()
    fixtures = [
        {'key': 'tracking', 'file': tracking(), 'subject': 'Rastreio: teste de privacidade', 'messageId': '<rastreio.fixture@palette.test>', 'seen': False},
        {'key': 'latin1', 'file': latin1(), 'subject': 'Texto antigo sem charset', 'messageId': '<latin1.fixture@palette.test>', 'seen': True, 'text': 'Ação, não, coração'},
        {'key': 'attachments', 'file': attach_file, 'subject': 'Relatório com anexos', 'messageId': '<anexos.fixture@palette.test>', 'seen': False, 'attachments': attach_list, 'inline': inline_list},
        {'key': 'link', 'file': deceptive_link(), 'subject': 'Confirme seus dados bancários', 'messageId': '<link.fixture@palette.test>', 'seen': False,
         'linkText': 'https://banco.exemplo.com.br', 'linkHref': 'https://golpe.exemplo.net/x', 'honestText': 'www.exemplo.com.br/ok', 'honestHref': 'https://www.exemplo.com.br/ok', 'blockHeight': LINK_BLOCK},
    ]
    fillers = 120
    filler_unseen = len([i for i in range(1, fillers + 1) if i % 4 == 0])
    manifest = {
        '_comment': 'Gerado por make-fixtures.py. As mensagens de enchimento são criadas por seed.py (1 em cada 4 não lida).',
        'user': 'ana@palette.test',
        'fillers': {'count': fillers, 'unseenEvery': 4, 'subject': 'Mensagem de enchimento {n:03d}'},
        'inbox': {'total': fillers + len(fixtures), 'unseen': filler_unseen + len([f for f in fixtures if not f['seen']])},
        'fixtures': fixtures,
        'tracker': {'base': TRACKER, 'imagePaths': IMAGE_PATHS, 'forbiddenPaths': FORBIDDEN_PATHS},
        'folders': {
            'special': {'Drafts': 'drafts', 'Sent': 'sent', 'Trash': 'trash', 'Junk': 'junk', 'Archive': 'archive'},
            'other': [f['path'] for f in SEEDED_FOLDERS],
            'delimiter': '/',
            # Pastas comuns da ana com mensagens (seed.py): acento, "&", colchetes, subpasta e mãe implícita
            'seeded': SEEDED_FOLDERS,
            'implicitParents': ['Recibos & Notas'],
            'subject': 'Mensagem semeada {key} {n:02d}',
        },
    }
    with open(os.path.join(OUT, 'manifest.json'), 'w', encoding='utf-8') as f:
        json.dump(manifest, f, ensure_ascii=False, indent=2)
        f.write('\n')
    print('fixtures em', OUT, '| Entrada:', manifest['inbox'])


if __name__ == '__main__':
    main()
