'use strict';
// Armazenamento em JSON (contas, janela e configurações) em userData/palette.json.
// Grava com atraso de 300 ms e de forma atômica (arquivo temporário com fsync + rename), mantendo a versão
// anterior em palette.json.bak. Só substitui o arquivo depois de reler o que foi gravado: disco cheio nunca troca o
// arquivo bom por um pela metade. Arquivo corrompido (queda de energia) não apaga as contas: ele é guardado como
// palette.json.corrupt-<data>, a leitura cai para o .bak e a recuperação é gravada na hora.
const fs = require('node:fs');
const path = require('node:path');

class Store {
  constructor(file, defaults) {
    this.file = file;
    this.backup = `${file}.bak`;
    const saved = this.read();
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

module.exports = { Store };
