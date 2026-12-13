'use strict';
// Senhas das contas de e-mail: nunca no palette.json. Cada conta tem userData/mail/<id>.secret = saída de
// safeStorage.encryptStringAsync(JSON.stringify({ password, smtpPassword? })) — Keychain no macOS, DPAPI no Windows,
// Secret Service/KWallet no Linux. Sempre a API assíncrona (a síncrona sai no Electron 46 e o Keychain pode segurar a
// thread esperando o usuário). Gravação atômica (temporário + rename, modo 0600).
// Linux sem chaveiro: o fallback do Chromium cifra com a chave fixa "peanuts" (texto cifrado começando com "v10") ou
// usa basic_text — é praticamente texto puro, então nada é gravado: a senha fica só na memória desta sessão
// (memoryOnly; a barra avisa nas Configurações e a conta pede a senha a cada abertura).
// memoryOnly nunca apaga um <id>.secret que já existe: ele só pode ter sido gravado com um chaveiro de verdade, e o
// chaveiro pode estar fora só nesta sessão (início automático no Linux antes do gnome-keyring/KWallet, Secret
// Service trancado). Apagar obrigaria a gerar de novo as senhas de app. Só remove() (conta removida) apaga o arquivo.
// Testes: PALETTE_MAIL_MEMORY_SECRETS=1 força memoryOnly; PALETTE_MAIL_FAKE_SAFESTORAGE=1 (só no smoke, decidido por
// quem chama) troca o safeStorage por createFakeSafeStorage(), reversível em JS, sem tocar no Keychain.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_SECRET = 4096;

const validSecret = (value) =>
  !!value &&
  typeof value === 'object' &&
  typeof value.password === 'string' &&
  value.password.length > 0 &&
  value.password.length <= 1000 &&
  (value.smtpPassword == null || (typeof value.smtpPassword === 'string' && value.smtpPassword.length <= 1000));

/** Só os campos conhecidos (smtpPassword só se diferente da senha). */
const cleanSecret = (value) => {
  const out = { password: value.password };
  if (value.smtpPassword && value.smtpPassword !== value.password) out.smtpPassword = value.smtpPassword;
  return out;
};

/** safeStorage falso e reversível (XOR + prefixo), só para o smoke testar a gravação e a leitura do arquivo. */
function createFakeSafeStorage() {
  const MAGIC = Buffer.from('pfk1');
  const xor = (buf) => Buffer.from(buf.map((b) => b ^ 0x5a));
  return {
    fake: true,
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async (text) => Buffer.concat([MAGIC, xor(Buffer.from(String(text), 'utf8'))]),
    decryptStringAsync: async (buf) => {
      if (!Buffer.isBuffer(buf) || !buf.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('formato desconhecido');
      return { result: xor(buf.subarray(MAGIC.length)).toString('utf8'), shouldReEncrypt: false };
    },
    getSelectedStorageBackend: () => 'fake',
  };
}

/**
 * createSecrets({ dir, safeStorage, memoryOnly, platform, onChange, onLog }) →
 * { ready, save(id, secret), load(id, { fresh }), remove(id), status() }.
 * Preguiçoso: o safeStorage (Keychain no macOS) só é consultado quando alguém lê `ready` ou grava/lê uma senha — quem
 * não tem conta de e-mail nunca vê o pedido de acesso ao chaveiro (o app ad-hoc muda de assinatura a cada versão e o
 * macOS perguntaria de novo). status() é síncrono (vai no estado da barra): antes disso, backend 'unknown'.
 */
function createSecrets({ dir, safeStorage, memoryOnly = false, platform = process.platform, onChange = () => {}, onLog = () => {} }) {
  const cache = new Map(); // id → { password, smtpPassword? } (o motor já guarda em memória; aqui evita pedir o Keychain de novo)
  const generation = new Map(); // id → contador de remoções: gravação que termina depois de um remove() não deixa arquivo
  const touched = new Map(); // id → contador de save()/remove(): leitura que termina depois disso não sobrescreve o cache
  const memoryTried = new Set(); // ids cujo arquivo já se tentou decifrar nesta sessão só na memória (sem repetir o aviso)
  const bump = (id) => touched.set(id, (touched.get(id) || 0) + 1);
  const state = { memoryOnly: !!memoryOnly, available: false, backend: memoryOnly ? 'memory' : 'unknown', checked: false };
  const fileOf = (id) => path.join(dir, `${id}.secret`);
  const checkId = (id) => {
    if (typeof id !== 'string' || !ID_RE.test(id)) throw new Error('id de conta inválido');
  };
  const goMemoryOnly = (why) => {
    if (state.memoryOnly) return;
    state.memoryOnly = true;
    onLog(`cofre só na memória (${why})`); // "senhas…" é a linha da 1.5.x: o Store a procura no calls.log (outra versão abriu)
    onChange();
  };

  let readyPromise = null;
  const init = () => readyPromise || (readyPromise = check().then(() => onLog(`cofre: ${JSON.stringify(status())}`)));
  const check = async () => {
    if (state.memoryOnly) {
      state.checked = true;
      return;
    }
    try {
      state.available = !!safeStorage && (await safeStorage.isAsyncEncryptionAvailable());
    } catch {
      state.available = false;
    }
    if (!state.available) {
      state.backend = 'unavailable';
      state.checked = true;
      goMemoryOnly('cifragem indisponível');
      return;
    }
    if (safeStorage.fake) state.backend = 'fake';
    else if (platform === 'darwin') state.backend = 'keychain';
    else if (platform === 'win32') state.backend = 'dpapi';
    else {
      let backend = 'unknown';
      try {
        backend = safeStorage.getSelectedStorageBackend();
      } catch {}
      state.backend = backend;
      if (backend === 'basic_text') goMemoryOnly('Linux sem chaveiro (basic_text)');
      else {
        // O os_crypt assíncrono decide o próprio provedor: "v10" = chave fixa (sem Secret Service/KWallet)
        try {
          const probe = await safeStorage.encryptStringAsync('palette');
          if (Buffer.isBuffer(probe) && probe.subarray(0, 3).toString('latin1') === 'v10') {
            state.backend = `${backend}/v10`;
            goMemoryOnly('Linux sem chaveiro (chave fixa v10)');
          }
        } catch {
          goMemoryOnly('cifragem falhou');
        }
      }
    }
    state.checked = true;
  };

  async function writeAtomic(file, data) {
    await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
    const tmp = `${file}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    const handle = await fs.promises.open(tmp, 'w', 0o600);
    try {
      await handle.writeFile(data);
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await fs.promises.chmod(tmp, 0o600);
      await fs.promises.rename(tmp, file);
    } catch (e) {
      await fs.promises.rm(tmp, { force: true }).catch(() => {});
      throw e;
    }
  }

  /** Grava (ou só guarda na memória). → { stored: 'file' | 'memory' }. */
  async function save(id, secret) {
    checkId(id);
    if (!validSecret(secret)) throw new Error('senha inválida');
    const clean = cleanSecret(secret);
    const gen = generation.get(id) || 0;
    cache.set(id, clean);
    bump(id);
    await init();
    // Só na memória: o arquivo que já existe fica (gravado com chaveiro; a próxima sessão com chaveiro ainda o lê)
    if (state.memoryOnly) return { stored: 'memory' };
    const encrypted = await safeStorage.encryptStringAsync(JSON.stringify(clean));
    if (platform === 'linux' && !safeStorage.fake && Buffer.isBuffer(encrypted) && encrypted.subarray(0, 3).toString('latin1') === 'v10') {
      goMemoryOnly('Linux sem chaveiro (chave fixa v10)');
      return { stored: 'memory' };
    }
    if (!Buffer.isBuffer(encrypted) || !encrypted.length || encrypted.length > MAX_SECRET * 4) throw new Error('cifragem falhou');
    if ((generation.get(id) || 0) !== gen) return { stored: 'memory' }; // a conta foi removida enquanto cifrava
    await writeAtomic(fileOf(id), encrypted);
    if ((generation.get(id) || 0) !== gen) await fs.promises.rm(fileOf(id), { force: true }).catch(() => {});
    return { stored: 'file' };
  }

  /**
   * Senha da conta ou null (sem arquivo, Keychain negado, arquivo de outro formato). fresh = relê o arquivo.
   * Só na memória: vale a senha digitada nesta sessão (é mais nova que o arquivo); sem ela, tenta uma vez o arquivo de
   * uma sessão com chaveiro (sem a chave dele, falha calado → null). Com PALETTE_MAIL_MEMORY_SECRETS o safeStorage
   * nunca foi consultado (available false): nem tenta.
   */
  async function load(id, { fresh = false } = {}) {
    checkId(id);
    if (!fresh && cache.has(id)) return { ...cache.get(id) };
    await init();
    if (state.memoryOnly) {
      if (cache.has(id)) return { ...cache.get(id) };
      if (!state.available || memoryTried.has(id)) return null;
      memoryTried.add(id);
    }
    const seen = touched.get(id) || 0;
    let data;
    try {
      data = await fs.promises.readFile(fileOf(id));
    } catch (e) {
      if (e.code !== 'ENOENT') onLog(`senha ilegível (${e.code || 'erro'})`);
      return null;
    }
    if (!data.length || data.length > MAX_SECRET * 4) return null;
    try {
      const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(data);
      const parsed = JSON.parse(result);
      if (!validSecret(parsed)) return null;
      const clean = cleanSecret(parsed);
      // Senha nova gravada ou conta removida enquanto decifrava: vale o que está no cache (ou nada)
      if ((touched.get(id) || 0) !== seen) return cache.has(id) ? { ...cache.get(id) } : null;
      cache.set(id, clean);
      if (shouldReEncrypt && !state.memoryOnly) save(id, clean).catch((e) => onLog(`não foi possível regravar a senha (${e.message})`));
      return { ...clean };
    } catch {
      onLog('não foi possível decifrar a senha (chaveiro negado ou trocado)');
      return null;
    }
  }

  async function remove(id) {
    checkId(id);
    cache.delete(id);
    bump(id);
    generation.set(id, (generation.get(id) || 0) + 1);
    await fs.promises.rm(fileOf(id), { force: true }).catch(() => {});
  }

  /** Esquece o que está na memória (o próximo load relê o arquivo). */
  const forgetCache = (id) => (id ? cache.delete(id) : cache.clear());

  const status = () => ({ secure: state.checked && state.available && !state.memoryOnly, backend: state.backend, memoryOnly: state.memoryOnly });

  return {
    get ready() {
      return init();
    },
    save,
    load,
    remove,
    forgetCache,
    status,
  };
}

module.exports = { createSecrets, createFakeSafeStorage };
