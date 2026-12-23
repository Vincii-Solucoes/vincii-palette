'use strict';
// Entrada do utilityProcess "Palette Mail" (iniciado por src/main/mail/service.js): liga o process.parentPort ao motor
// de src/mail/engine.js. Mensagens do main chegam em event.data; respostas e eventos voltam por postMessage.
const { createEngine } = require('./engine');
const { logCodes } = require('./errors');

const port = process.parentPort;
if (!port) {
  // Fora de um utilityProcess (ex.: `node worker.js`): não há com quem falar
  process.exit(1);
}

const post = (message) => {
  try {
    port.postMessage(message);
  } catch {
    // canal fechado: o main está encerrando
  }
};
const log = (message) => post({ type: 'event', account: null, name: 'log', data: { message } });

const engine = createEngine({ send: post, env: process.env });

port.on('message', (event) => {
  const message = event && event.data;
  // Linha "memória" do calls.log (1.7): só o main pede, e a resposta é só o RSS deste processo (o motor não é tocado)
  if (message && message.type === 'call' && message.method === 'memory') {
    let rss = null;
    try {
      rss = process.memoryUsage.rss();
    } catch {}
    post({ type: 'result', id: message.id, ok: true, value: { rss } });
    return;
  }
  engine.handle(message);
});

process.on('unhandledRejection', (reason) => {
  log(`erro interno não tratado (${logCodes(reason)})`);
});

let exiting = false;
process.on('uncaughtException', (err) => {
  // Um servidor hostil ou com defeito não pode derrubar todas as contas: o erro que nasceu numa conexão de uma conta
  // (o motor sabe pelo contexto assíncrono) derruba só aquela conexão, que volta pelo recuo normal. O motor loga os
  // códigos (nunca o texto do erro, que pode trazer conteúdo do servidor).
  let contained = false;
  try {
    contained = !exiting && engine.contain(err);
  } catch {
    contained = false;
  }
  if (contained) return;
  if (exiting) return;
  exiting = true;
  // Sem dono: estado desconhecido. Sai e deixa o main recriar o motor (ele reconfigura e religa as contas)
  log(`erro interno fatal (${logCodes(err)}); o motor vai reiniciar`);
  setTimeout(() => process.exit(1), 100);
});
