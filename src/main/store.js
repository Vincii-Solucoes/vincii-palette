'use strict';
// Armazenamento em JSON (contas, janela e configurações) em userData/palette.json.
// Grava com atraso de 300 ms e de forma atômica (arquivo temporário com fsync + rename), mantendo a versão
// anterior em palette.json.bak. Só substitui o arquivo depois de reler o que foi gravado: disco cheio nunca troca o
// arquivo bom por um pela metade. Arquivo corrompido (queda de energia) não apaga as contas: ele é guardado como
// palette.json.corrupt-<data>, a leitura cai para o .bak e a recuperação é gravada na hora.
const fs = require('node:fs');
const path = require('node:path');

// Gravado depois do writtenBy.at por mais que isso: outra versão (a 1.5.x guarda o campo, mas não o atualiza)
const OTHER_WRITER_GAP = 2 * 60 * 1000;
// A 1.5.x escreve esta linha no calls.log toda vez que abre com conta de e-mail (o cofre de senhas, antes do motor); a
// 1.6.0 escreve "e-mail cofre: …". Ela só grava o palette.json ao sair pelo Sair ou depois de uma ação (trocar de conta,
// mexer na janela): encerrada à força, ou no Windows desligando com ela na bandeja, o mtime não muda — a linha fica.
const OLDER_VERSION_LINE = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z) e-mail senhas\b/gm;
const LOG_TAIL_MAX = 4 * 1024 * 1024; // o calls.log gira em 512 KB; um maior que isso só é lido no fim

function readTail(file, max) {
  let fd = null;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, max);
    const buf = Buffer.alloc(len);
    let got = 0;
    while (got < len) {
      const n = fs.readSync(fd, buf, got, len - got, size - len + got);
      if (!n) break;
      got += n;
    }
    return buf.subarray(0, got).toString('utf8');
  } catch {
    return '';
  } finally {
    if (fd != null) {
      try {
        fs.closeSync(fd);
      } catch {}
    }
  }
}

/** Alguma linha da 1.5.x (aberta com conta de e-mail) nos logs depois de `at` (ms)? Arquivo que falta não conta. */
function olderVersionLogged(files, at) {
  if (!Array.isArray(files) || !Number.isFinite(at)) return false;
  for (const file of files) {
    const text = readTail(file, LOG_TAIL_MAX);
    if (!text.includes(' e-mail senhas')) continue;
    for (const m of text.matchAll(OLDER_VERSION_LINE)) if (Date.parse(m[1]) > at) return true;
  }
  return false;
}

class Store {
  /**
   * stamp (1.6.0): { version } posto em writtenBy, com a hora, a cada gravação; otherWriter diz se outra versão usou o
   * perfil depois: gravou o palette.json (mtime além do writtenBy.at) ou abriu (linha dela num dos otherLogs).
   */
  constructor(file, defaults, { stamp = null, otherLogs = null } = {}) {
    this.file = file;
    this.backup = `${file}.bak`;
    this.stamp = stamp && typeof stamp === 'object' ? stamp : null;
    const saved = this.read();
    this.otherWriter = false;
    const by = saved && saved.writtenBy;
    if (this.stamp && !this.recovered && by && typeof by === 'object' && Number.isFinite(by.at)) {
      try {
        this.otherWriter = fs.statSync(file).mtimeMs - by.at > OTHER_WRITER_GAP;
      } catch {}
      if (!this.otherWriter && otherLogs) this.otherWriter = olderVersionLogged(otherLogs, by.at);
    }
    this.data = { ...defaults, ...saved };
    // settings mesclado chave a chave: um arquivo antigo sem uma opção nova recebe o padrão dela
    if (defaults.settings && saved.settings && typeof saved.settings === 'object') this.data.settings = { ...defaults.settings, ...saved.settings };
    this.timer = null;
    if (this.recovered) this.flush();
  }

  static parse(file) {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data) || (data.accounts != null && !Array.isArray(data.accounts))) throw new Error('formato inválido');
    return data;
  }

  read() {
    try {
      return Store.parse(this.file);
    } catch (e) {
      if (e.code !== 'ENOENT') {
        console.error('[store] palette.json ilegível:', e.message);
        try {
          fs.renameSync(this.file, `${this.file}.corrupt-${new Date().toISOString().replace(/[:.]/g, '-')}`);
        } catch {}
      }
      try {
        const saved = Store.parse(this.backup);
        this.recovered = true;
        return saved;
      } catch {
        return {}; // primeira execução, ou nada legível
      }
    }
  }

  get(key) {
    return this.data[key];
  }

  set(key, value) {
    this.data[key] = value;
    this.schedule();
  }

  schedule() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 300);
  }

  flush() {
    clearTimeout(this.timer);
    this.timer = null;
    if (this.stamp) this.data.writtenBy = { ...this.stamp, at: Date.now() };
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      const fd = fs.openSync(tmp, 'w');
      try {
        fs.writeFileSync(fd, JSON.stringify(this.data, null, 2)); // repete até acabar ou lança (writeSync pode gravar só parte)
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      Store.parse(tmp); // gravação incompleta para aqui: o arquivo bom continua no lugar
      try {
        Store.parse(this.file); // só vira backup o que ainda está bom
        const tmpBackup = `${this.backup}.tmp`;
        fs.copyFileSync(this.file, tmpBackup);
        fs.renameSync(tmpBackup, this.backup);
      } catch {}
      fs.renameSync(tmp, this.file);
    } catch (e) {
      console.error('[store] falha ao salvar:', e.message);
    }
  }
}

module.exports = { Store, olderVersionLogged };
