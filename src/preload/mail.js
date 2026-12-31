'use strict';
// Ponte da tela de e-mail (src/renderer/mail, uma por conta de e-mail) com o processo principal. Expõe só a API da
// tela — nada de ipcRenderer no window — e copia os parâmetros campo a campo (o main valida de novo e põe a conta).
// Eventos do main ('state', 'open' de uma notificação…) podem chegar antes de a tela assinar: ficam guardados e são
// entregues na ordem ao primeiro onEvent. Os avisos wa:* que o main manda a todas as views são ignorados (não há
// ouvinte para eles aqui), menos o wa:mem da linha "memória" do calls.log (1.7), que só leva números deste processo.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const MAX_QUEUED = 200;
const queued = [];
const handlers = [];

function deliver(name, data) {
  for (const handler of handlers) {
    try {
      handler(name, data);
    } catch {
      // erro da tela não derruba a entrega aos outros ouvintes
    }
  }
}

ipcRenderer.on('mail:event', (_event, name, data) => {
  if (typeof name !== 'string') return;
  if (handlers.length) {
    deliver(name, data);
    return;
  }
  if (queued.length >= MAX_QUEUED) queued.shift();
  queued.push([name, data]);
});

ipcRenderer.on('wa:mem', (_event, token) => {
  let data = null;
  try {
    const heap = process.getHeapStatistics();
    data = { heapUsed: heap.usedHeapSize, heapTotal: heap.totalHeapSize, blink: process.getBlinkMemoryInfo().allocated };
  } catch {
    // sem os números: a linha diz "sem-resposta"
  }
  ipcRenderer.send('wa:mem', String(token), data);
});

const text = (value) => (typeof value === 'string' ? value : value == null ? '' : String(value));
const attachment = (p) => ({ folder: text(p && p.folder), uid: Number(p && p.uid), id: text(p && p.id), filename: text(p && p.filename) });
// Assinatura (1.6.0): só o tipo, o texto alternativo, a largura, o link e os tokens dos arquivos escolhidos no main
const sigSpec = (s) => {
  const out = { kind: text(s && s.kind), alt: text(s && s.alt).slice(0, 1000), link: text(s && s.link).slice(0, 2000) };
  if (s && Number.isInteger(s.width)) out.width = s.width;
  if (s && typeof s.imageToken === 'string') out.imageToken = s.imageToken.slice(0, 64);
  if (s && typeof s.importToken === 'string') out.importToken = s.importToken.slice(0, 64);
  return out;
};

/**
 * Arquivos soltos na tela (1.9). O caminho sai daqui direto para o main, nunca para a página: só um File que veio do
 * disco tem caminho (um montado pela página dá '' e o que não é File lança). Sem caminho (imagem arrastada do navegador),
 * vão os bytes, até 25 MB somados, e o main os guarda num arquivo temporário.
 */
const MAX_DROP_FILES = 200;
const MAX_DROP_BYTES = 25 * 1024 * 1024;
async function dropFiles(files, opts) {
  const list = [];
  let bytes = 0;
  const all = Array.isArray(files) ? files : [];
  for (const file of all.slice(0, MAX_DROP_FILES)) {
    let path = '';
    try {
      path = webUtils.getPathForFile(file);
    } catch {
      continue;
    }
    // O nome vem do File: um anexo arrastado do Outlook (Windows) passa por um temporário que pode ter outro nome
    const name = text(file.name).slice(0, 500);
    if (path) {
      list.push({ path, name });
      continue;
    }
    if (bytes + file.size > MAX_DROP_BYTES) list.push({ name, large: true });
    else {
      bytes += file.size;
      try {
        list.push({ name, bytes: new Uint8Array(await file.arrayBuffer()) });
      } catch {
        list.push({ name });
      }
    }
  }
  return ipcRenderer.invoke('mail:drop-files', list, { focus: !!(opts && opts.focus === true), extra: Math.max(0, all.length - MAX_DROP_FILES) });
}

contextBridge.exposeInMainWorld('mail', {
  info: () => ipcRenderer.invoke('mail:info'),
  call: (method, params) => ipcRenderer.invoke('mail:call', text(method), params && typeof params === 'object' ? params : {}),
  pickFiles: () => ipcRenderer.invoke('mail:pick-files'),
  dropFiles,
  saveAttachment: (p) => ipcRenderer.invoke('mail:save-attachment', attachment(p)),
  openAttachment: (p) => ipcRenderer.invoke('mail:open-attachment', attachment(p)),
  openLink: (url) => ipcRenderer.send('mail:open-link', text(url)),
  setRemoteImages: (allow) => ipcRenderer.send('mail:remote-images', allow === true),
  setPassword: (p) => {
    const data = { password: text(p && p.password) };
    if (p && typeof p.smtpPassword === 'string' && p.smtpPassword) data.smtpPassword = p.smtpPassword;
    return ipcRenderer.invoke('mail:set-password', data);
  },
  updateIdentity: (p) =>
    ipcRenderer.invoke('mail:update-identity', {
      displayName: text(p && p.displayName),
      signature: text(p && p.signature),
      ...(p && p.sig && typeof p.sig === 'object' ? { sig: sigSpec(p.sig) } : {}),
    }),
  signaturePickImage: () => ipcRenderer.invoke('mail:signature-pick-image'),
  signatureImport: () => ipcRenderer.invoke('mail:signature-import'),
  signatureFetch: (token) => ipcRenderer.invoke('mail:signature-fetch', text(token).slice(0, 64)),
  // sem rascunho: a prévia da assinatura guardada (faixa do editor); com ele: a do modal, antes de salvar
  signaturePreview: (p) => ipcRenderer.invoke('mail:signature-preview', p && typeof p === 'object' ? { sig: sigSpec(p.sig), text: text(p.text).slice(0, 4000) } : null),
  // Etiquetas e sugestões de endereços (1.6.0): campos copiados um a um (a palavra-chave nunca sai da tela)
  updateTags: (list) =>
    ipcRenderer.invoke(
      'mail:update-tags',
      Array.isArray(list) ? list.slice(0, 50).map((t) => ({ ...(t && typeof t.id === 'string' ? { id: t.id } : {}), name: text(t && t.name), tone: Number(t && t.tone) })) : [],
    ),
  contacts: (query, limit) => ipcRenderer.invoke('mail:contacts', { query: text(query).slice(0, 100), limit: Number.isInteger(limit) ? limit : 8 }),
  forgetContact: (address) => ipcRenderer.invoke('mail:contact-forget', text(address).slice(0, 254)),
  clearContacts: () => ipcRenderer.invoke('mail:contacts-clear'),
  // Agrupar conversas (1.6.0): configuração do app; o main grava e avisa todas as telas ('prefs')
  setConversations: (on) => ipcRenderer.invoke('mail:set-conversations', on === true),
  onEvent: (handler) => {
    if (typeof handler !== 'function') return;
    handlers.push(handler);
    if (handlers.length === 1) for (const [name, data] of queued.splice(0)) deliver(name, data);
  },
});
