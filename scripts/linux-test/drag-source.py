#!/usr/bin/env python3
"""Origem de um arrasto de arquivos de verdade no X11 (XDND), para o smoke do e-mail no contêiner (etapa "arrastar").

Uma janelinha GTK sem moldura em (x, y): arrastar dela com o mouse (xdotool) leva os arquivos como text/uri-list, como
faz o gerenciador de arquivos.   python3 drag-source.py <x> <y> <arquivo>...
"""
import sys
from pathlib import Path

import gi

gi.require_version("Gdk", "3.0")
gi.require_version("Gtk", "3.0")
from gi.repository import Gdk, Gtk  # noqa: E402

x, y = int(sys.argv[1]), int(sys.argv[2])
uris = [Path(p).as_uri() for p in sys.argv[3:]]

win = Gtk.Window(type=Gtk.WindowType.POPUP)  # sem gerenciador de janelas no Xvfb: fica por cima, onde for posta
win.set_default_size(50, 40)
box = Gtk.EventBox()
box.add(Gtk.Label(label="arq"))
win.add(box)
box.drag_source_set(Gdk.ModifierType.BUTTON1_MASK, [], Gdk.DragAction.COPY)
box.drag_source_add_uri_targets()
box.connect("drag-data-get", lambda _w, _c, data, _i, _t: data.set_uris(uris))
box.connect("drag-begin", lambda *_: print("arrasto: começou", flush=True))
box.connect("drag-failed", lambda _w, _c, why: print(f"arrasto: não aceito ({why.value_nick})", flush=True) or False)
box.connect("drag-end", lambda _w, c: print(f"arrasto: terminou ({c.get_selected_action().value_nicks})", flush=True))
win.move(x, y)
win.show_all()
print(f"origem em {x},{y} com {len(uris)} arquivo(s)", flush=True)
Gtk.main()
