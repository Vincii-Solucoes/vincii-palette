'use strict';
// Configura a sessão (partition) de cada conta (WhatsApp ou Telegram): user agent de Chrome, permissões de
// microfone/câmera/notificações (chamadas de voz e vídeo), compartilhamento de tela, corretor
// ortográfico e downloads direto na pasta Downloads.
const { app, desktopCapturer, systemPreferences } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { SERVICES, isService: isServiceKey } = require('./constants');
const { spellEnabled, spellLanguagesFor } = require('./spell');

// O WhatsApp Web recusa "navegadores não suportados": o UA padrão do Electron traz o nome do app e
// "Electron/x.y". Enviamos o mesmo UA do Chrome da versão de Chromium embutida (o Chrome também
// congela a versão do macOS em 10_15_7).
const PLATFORM_UA = {
  darwin: 'Macintosh; Intel Mac OS X 10_15_7',
  win32: 'Windows NT 10.0; Win64; x64',
  linux: 'X11; Linux x86_64',
};
const USER_AGENT = `Mozilla/5.0 (${PLATFORM_UA[process.platform] || PLATFORM_UA.linux}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome} Safari/537.36`;

// Só o que o WhatsApp Web e o Telegram Web precisam; o resto (geolocalização, MIDI, background-sync, ...) é negado.
const ALLOWED_PERMISSIONS = new Set([
  'media',
  'notifications',
  'clipboard-sanitized-write', // colar continua funcionando sem 'clipboard-read' (ler a área de transferência fica negado)
  'fullscreen',
  'display-capture',
  'speaker-selection',
  'fileSystem', // anexar/salvar pela File System Access API (showOpenFilePicker/showSaveFilePicker): sempre mediado pelo diálogo do sistema
]);

/** Página do próprio serviço da conta (a partition é de um serviço só; o Outlook tem mais de uma origem). */
function isServiceOrigin(url, origins) {
  try {
    return origins.includes(new URL(url).origin);
  } catch {
    return false;
  }
}

/** No macOS, pede a autorização de microfone/câmera ao sistema (TCC) antes de liberar o getUserMedia. */
async function ensureMacMediaAccess(mediaTypes) {
  if (process.platform !== 'darwin') return true;
  for (const type of mediaTypes) {
    const kind = type === 'video' ? 'camera' : 'microphone';
    if (systemPreferences.getMediaAccessStatus(kind) === 'granted') continue;
    const ok = await systemPreferences.askForMediaAccess(kind);
    if (!ok) return false;
  }
  return true;
}

function applySpellLanguages(ses, languages) {
  // macOS usa o corretor do sistema: aceita palavras dos idiomas do sistema e sugere no idioma do app (o 1º do
  // sistema que o app tem); setSpellCheckerLanguages não faz nada lá (conferido no Electron 44)
  if (process.platform === 'darwin') return;
  try {
    // Nenhum idioma marcado em Configurações = corretor desligado (até a 1.6.0 caía para o inglês); a regra, testada sem
    // Electron, está em src/main/spell.js
    const enabled = spellEnabled(languages);
    ses.setSpellCheckerEnabled(enabled);
    if (!enabled) return;
    ses.setSpellCheckerLanguages(spellLanguagesFor(languages, ses.availableSpellCheckerLanguages));
  } catch (e) {
    console.warn('[spell] não foi possível definir idiomas:', e.message);
  }
}

function uniquePath(dir, name) {
  const ext = path.extname(name);
  const base = name.slice(0, name.length - ext.length);
  let candidate = path.join(dir, name);
  for (let i = 2; fs.existsSync(candidate); i++) candidate = path.join(dir, `${base} (${i})${ext}`);
  return candidate;
}

const configured = new WeakSet();

function configureSession(ses, { service = 'whatsapp', spellLanguages, getSettings = () => ({}), pickSave = null } = {}) {
  if (configured.has(ses)) {
    applySpellLanguages(ses, spellLanguages);
    return;
  }
  configured.add(ses);
  const { origins } = SERVICES[isServiceKey(service) ? service : 'whatsapp'];
  const isService = (url) => isServiceOrigin(url, origins);

  ses.setUserAgent(USER_AGENT);

  ses.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const url = (details && details.requestingUrl) || webContents.getURL();
    if (!isService(url) || !ALLOWED_PERMISSIONS.has(permission)) return callback(false);
    if (permission !== 'media') return callback(true);
    const types = details && Array.isArray(details.mediaTypes) && details.mediaTypes.length ? details.mediaTypes : ['audio', 'video'];
    ensureMacMediaAccess(types).then(
      (ok) => callback(ok),
      () => callback(false),
    );
  });
  ses.setPermissionCheckHandler((_webContents, permission, requestingOrigin) => ALLOWED_PERMISSIONS.has(permission) && isService(requestingOrigin));

  // Compartilhar tela numa chamada: no macOS 15+ o seletor nativo do sistema decide; nos demais
  // sistemas vai a tela principal (sem seletor de janela por enquanto).
  ses.setDisplayMediaRequestHandler(
    (_request, callback) => {
      desktopCapturer
        .getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } })
        .then((sources) => {
          if (!sources.length) return callback({});
          const streams = { video: sources[0] };
          if (process.platform === 'win32') streams.audio = 'loopback';
          callback(streams);
        })
        .catch(() => callback({}));
    },
    { useSystemPicker: true },
  );

  applySpellLanguages(ses, spellLanguages);

  // Downloads (fotos, documentos): por padrão pergunta onde salvar (diálogo do sistema, sugerindo a pasta
  // Downloads); com a opção "Perguntar onde salvar" desligada, salva direto em Downloads sem sobrescrever.
  ses.on('will-download', (_event, item) => {
    // Sem separadores, caracteres de controle ou nomes só de pontos (".." viraria a pasta de cima)
    const name = (item.getFilename() || 'arquivo').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+$/, '').trim() || 'arquivo';
    const target = uniquePath(app.getPath('downloads'), name);
    const settings = getSettings() || {};
    if (settings.askWhereToSave !== false && typeof pickSave === 'function') {
      // Seletor do Palette: baixa numa pasta temporária e, ao terminar, pergunta onde guardar
      const tmpDir = path.join(app.getPath('temp'), 'palette-downloads');
      fs.mkdirSync(tmpDir, { recursive: true });
      const tmpPath = uniquePath(tmpDir, name);
      item.setSavePath(tmpPath);
      item.once('done', async (_e, state) => {
        if (state !== 'completed') return;
        const chosen = await pickSave({ suggestedName: name });
        if (!chosen) return fs.rm(tmpPath, { force: true }, () => {});
        // Nome que já existe na pasta: salva como "nome (2).ext" em vez de sobrescrever sem perguntar
        const dest = fs.existsSync(chosen) ? uniquePath(path.dirname(chosen), path.basename(chosen)) : chosen;
        try {
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          fs.copyFileSync(tmpPath, dest);
          fs.rmSync(tmpPath, { force: true });
        } catch (e) {
          console.error('[download] não foi possível salvar em', dest, e.message);
        }
      });
      return;
    }
    if (settings.askWhereToSave !== false) item.setSaveDialogOptions({ title: 'Salvar arquivo', defaultPath: target });
    else item.setSavePath(target);
    item.once('done', (_e, state) => {
      if (state === 'completed' && process.platform === 'darwin') app.dock.downloadFinished(item.getSavePath() || target);
    });
  });
}

module.exports = { configureSession, applySpellLanguages, USER_AGENT };
