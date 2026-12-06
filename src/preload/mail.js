'use strict';
// Ponte da tela de e-mail (src/renderer/mail, uma por conta de e-mail) com o processo principal. Expõe só a API da
// tela — nada de ipcRenderer no window — e copia os parâmetros campo a campo (o main valida de novo e põe a conta).
// Eventos do main ('state', 'open' de uma notificação…) podem chegar antes de a tela assinar: ficam guardados e são
// entregues na ordem ao primeiro onEvent. Os avisos wa:* que o main manda a todas as views são ignorados (não há
// ouvinte para eles aqui).
const { contextBridge, ipcRenderer } = require('electron');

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

const text = (value) => (typeof value === 'string' ? value : value == null ? '' : String(value));
const attachment = (p) => ({ folder: text(p && p.folder), uid: Number(p && p.uid), id: text(p && p.id), filename: text(p && p.filename) });

contextBridge.exposeInMainWorld('mail', {
  info: () => ipcRenderer.invoke('mail:info'),
  call: (method, params) => ipcRenderer.invoke('mail:call', text(method), params && typeof params === 'object' ? params : {}),
  pickFiles: () => ipcRenderer.invoke('mail:pick-files'),
  saveAttachment: (p) => ipcRenderer.invoke('mail:save-attachment', attachment(p)),
  openAttachment: (p) => ipcRenderer.invoke('mail:open-attachment', attachment(p)),
  openLink: (url) => ipcRenderer.send('mail:open-link', text(url)),
  setRemoteImages: (allow) => ipcRenderer.send('mail:remote-images', allow === true),
  setPassword: (p) => {
    const data = { password: text(p && p.password) };
    if (p && typeof p.smtpPassword === 'string' && p.smtpPassword) data.smtpPassword = p.smtpPassword;
    return ipcRenderer.invoke('mail:set-password', data);
  },
  updateIdentity: (p) => ipcRenderer.invoke('mail:update-identity', { displayName: text(p && p.displayName), signature: text(p && p.signature) }),
  onEvent: (handler) => {
    if (typeof handler !== 'function') return;
    handlers.push(handler);
    if (handlers.length === 1) for (const [name, data] of queued.splice(0)) deliver(name, data);
  },
});
