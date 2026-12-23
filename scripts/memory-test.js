'use strict';
// Testes da memória (1.7), sem Electron: node scripts/memory-test.js (< 1 s; MEMORY_ROOT=<pasta com src/> testa outra
// versão): a linha "memória:" do calls.log (src/main/memory.js) e a conferência do smoke.
const path = require('node:path');

const root = process.env.MEMORY_ROOT ? path.resolve(process.env.MEMORY_ROOT) : path.join(__dirname, '..');
let passed = 0;
let failed = 0;
const check = (name, cond, detail) => {
  if (cond) passed++;
  else {
    failed++;
    console.log(`FALHOU ${name}${detail !== undefined ? ` — ${JSON.stringify(detail).slice(0, 400)}` : ''}`);
  }
};

let M;
try {
  M = require(path.join(root, 'src', 'main', 'memory.js'));
} catch (e) {
  console.log(`FALHOU carregar src/main/memory.js — ${e.message}`);
  console.log(`memory-test: 0 PASS, 1 FAIL`);
  process.exit(1);
}

// ---------- Linha "memória:" ----------
{
  const K = 1024; // MB → KB
  const metrics = [
    { pid: 100, type: 'Browser', memory: { workingSetSize: 131 * K } },
    { pid: 101, type: 'GPU', memory: { workingSetSize: 210 * K } },
    { pid: 102, type: 'Utility', serviceName: 'network.mojom.NetworkService', memory: { workingSetSize: 20 * K } },
    { pid: 103, type: 'Utility', serviceName: 'audio.mojom.AudioService', memory: { workingSetSize: 8 * K } },
    { pid: 104, type: 'Utility', serviceName: 'node.mojom.NodeService', name: 'Palette Mail', memory: { workingSetSize: 60 * K } },
    { pid: 110, type: 'Tab', memory: { workingSetSize: 33 * K } }, // barra
    { pid: 111, type: 'Tab', memory: { workingSetSize: 700 * K } }, // wa#1
    { pid: 112, type: 'Tab', memory: { workingSetSize: 50 * K } }, // tg#2
    { pid: 113, type: 'Tab', memory: { workingSetSize: 30 * K } }, // iframe de outro site na wa#1
    { pid: 114, type: 'Tab', memory: { workingSetSize: 90 * K } }, // pop-out da ligação da wa#1
    { pid: 120, type: 'Tab', memory: { workingSetSize: 47 * K } }, // sem conta
    { pid: 121, type: 'Tab', memory: { workingSetSize: 45 * K } }, // sem conta
    { pid: 130, type: 'Utility', serviceName: 'storage.mojom.StorageService', memory: { workingSetSize: 12 * K } },
  ];
  const accounts = [
    { pos: 1, service: 'whatsapp', name: 'Conta teste', active: true, shown: true, hidden: false, pid: 111, framePids: [113, 111], privateKB: 667 * K, mem: { heapUsed: 370 * K, heapTotal: 420 * K, blink: 25 * K, pollMax: 1040 } },
    { pos: 2, service: 'telegram', name: 'Telegram Fulano', active: false, shown: false, hidden: true, pid: 112, framePids: [], privateKB: 48 * K, mem: { heapUsed: 15 * K, heapTotal: 20 * K, blink: 3 * K, pollMax: 1450 } },
    { pos: 3, service: 'outlook', name: 'ana@empresa.com.br', active: false, shown: true, hidden: false, pid: 0, framePids: [], mem: null },
    { pos: 4, service: 'mail', name: 'Pessoal', active: false, shown: false, hidden: false, pid: 140, privateKB: 41 * K, framePids: [], mem: null },
    { pos: 5, service: 'mail', name: 'Trabalho', active: false, shown: true, hidden: false, pid: 141, framePids: [], privateKB: 37 * K, mem: { heapUsed: 9 * K, heapTotal: 12 * K, blink: 2 * K, pollMax: 0 } },
  ];
  const line = M.formatMemoryLine({
    reason: 'intervalo',
    uptimeMin: 35.4,
    mainKB: 155 * K,
    motor: { pid: 104, rss: 35 * 1048576 },
    metrics,
    shellPid: 110,
    windowPids: [{ pid: 114, owner: 'wa#1' }, { pid: 999, owner: null }],
    accounts,
    a11y: false,
    platform: 'darwin',
  });
  check('1.1 formato da linha (regex)', M.MEMORY_LINE_RE.test(line), line);
  check('1.2 começa com memória: e o motivo', line.startsWith('memória: motivo=intervalo aberto=35 '), line);
  check('1.3 main, motor, gpu, rede, barra e a11y', / main=155 motor=35\(rss\) gpu=210\(rss\) rede=20\(rss\) barra=33\(rss\) a11y=não \| /.test(line), line);
  check('1.4 conta da tela', line.includes('| wa#1 privado=667 v8=370/420 blink=25 tela=sim mostrada=sim escondida=não poll=1.0 |'), line);
  check('1.5 conta escondida de verdade', line.includes('| tg#2 privado=48 v8=15/20 blink=3 tela=não mostrada=não escondida=sim poll=1.5 |'), line);
  check('1.6 sem processo e sem resposta', line.includes('| ol#3 sem-processo tela=não') && line.includes('| ml#4 privado=41 sem-resposta tela=não'), line);
  check('1.7 e-mail sem poll', line.includes('| ml#5 privado=37 v8=9/12 blink=2 tela=não mostrada=sim escondida=não |'), line);
  const outros = (/ outros=(\S+) sw=\d+$/.exec(line) || [])[1] || '';
  check('1.8 outros: iframe e janela atribuídos à conta, os sem conta pelo tipo', outros === 'iframe.wa#1:30,janela.wa#1:90,audio:8,tab:47,tab:45,storage:12(rss)' && line.endsWith(' sw=0'), line);
  check('1.9 motor, barra, contas, main, gpu e rede fora de "outros"', !/:(700|50|33|60|131|210|20)\b/.test(outros), outros);
  for (const a of accounts) check(`1.10 sem o nome da conta (${a.pos})`, !line.toLowerCase().includes(a.name.toLowerCase()), line);
  check('1.11 sem pid na linha', !/\b(100|101|102|103|104|110|111|112|113|114|120|121|130|140|141)\b/.test(line.replace(/=\d+|:\d+/g, '')), line);

  // Windows: privateBytes com o rótulo (priv)
  const win = M.formatMemoryLine({ mainKB: 100 * K, metrics: [{ pid: 1, type: 'Browser', memory: { workingSetSize: 1 } }, { pid: 2, type: 'GPU', memory: { workingSetSize: 300 * K, privateBytes: 150 * K } }, { pid: 3, type: 'Tab', memory: { workingSetSize: 60 * K, privateBytes: 40 * K } }], accounts: [], platform: 'win32' });
  check('1.12 Windows: privateBytes (priv)', win.includes(' gpu=150(priv) ') && win.endsWith(' outros=tab:40(priv) sw=0') && M.MEMORY_LINE_RE.test(win), win);

  // Service workers em processo próprio (WhatsApp Web): tantos renderers sem página quantos workers = "sw.wa"
  const base = { motor: null, metrics, shellPid: 110, windowPids: [{ pid: 114, owner: 'wa#1' }], accounts, platform: 'darwin' };
  const sw2 = M.formatMemoryLine({ ...base, workers: ['wa', 'wa'] });
  check('1.22 dois workers do WhatsApp = os dois renderers sem página', / outros=iframe\.wa#1:30,janela\.wa#1:90,audio:8,node:60,sw\.wa:47,sw\.wa:45,storage:12\(rss\) sw=2$/.test(sw2) && M.MEMORY_LINE_RE.test(sw2), sw2);
  const swMixed = M.formatMemoryLine({ ...base, workers: ['wa', 'tg'] });
  check('1.23 workers de serviços diferentes = "sw"', swMixed.includes(',sw:47,sw:45,') && swMixed.endsWith(' sw=2'), swMixed);
  const swFew = M.formatMemoryLine({ ...base, workers: ['wa'] });
  check('1.24 contagem diferente não adivinha', swFew.includes(',tab:47,tab:45,') && swFew.endsWith(' sw=1'), swFew);

  // Motor sem resposta do RPC: o RSS do getAppMetrics; sem motor (sem conta de e-mail): motor=-
  const noRpc = M.formatMemoryLine({ motor: { pid: 104, rss: null }, metrics, accounts: [] });
  check('1.13 motor sem resposta usa o getAppMetrics', noRpc.includes(' motor=60(rss) '), noRpc);
  const noMotor = M.formatMemoryLine({ motor: null, metrics, accounts: [] });
  check('1.14 sem motor', noMotor.includes(' motor=- ') && noMotor.includes('node:60'), noMotor);
  check('1.15 nada medido ainda', M.MEMORY_LINE_RE.test(M.formatMemoryLine({})), M.formatMemoryLine({}));
  const odd = M.formatMemoryLine({ reason: 'Ação "x" é' });
  check('1.16 motivo só com códigos', /^memória: motivo=[a-z0-9-]+ main=/.test(odd) && M.MEMORY_LINE_RE.test(odd), odd);
  // Nome de serviço com sublinhado (video_capture.mojom.VideoCaptureService, visto no smoke depois da ligação falsa)
  const vc = M.formatMemoryLine({ metrics: [{ pid: 7, type: 'Utility', serviceName: 'video_capture.mojom.VideoCaptureService', memory: { workingSetSize: 49 * K } }], accounts: [], platform: 'darwin' });
  check('1.25 sublinhado vira hífen (video-capture)', vc.includes('outros=video-capture:49(rss)') && M.MEMORY_LINE_RE.test(vc), vc);
  check('1.17 svcCode', M.svcCode('whatsapp') === 'wa' && M.svcCode('telegram') === 'tg' && M.svcCode('outlook') === 'ol' && M.svcCode('mail') === 'ml' && M.svcCode('???') === 'wa');

  // Conferência do smoke
  const stamp = (l) => `2026-12-21T12:00:00.000Z ${l}`;
  const oldLog = ['carregando conta="Conta teste" destino=web.whatsapp.com/', 'estado conta="Conta teste" precisa entrar'].map(stamp).join('\n');
  check('1.18 log da 1.6.0 (sem linha "memória:") não passa', M.checkMemoryLines(oldLog, ['Conta teste']).ok === false, M.checkMemoryLines(oldLog, ['Conta teste']));
  const goodLog = [oldLog, stamp(line), stamp('memória: liberada wa#2')].join('\n') + '\n';
  const good = M.checkMemoryLines(goodLog, ['Conta teste', 'Telegram Fulano', 'Pessoal']);
  check('1.19 log com a linha passa', good.ok && good.lines === 2 && good.withAccount === 1, good);
  const named = M.checkMemoryLines([goodLog, stamp('memória: motivo=x main=1 | wa#1 conta teste')].join('\n'), ['Conta teste']);
  check('1.20 nome de conta na linha reprova', !named.ok && named.named === 1, named);
  const malformed = M.checkMemoryLines([goodLog, stamp('memória: main=1 Conta=Fulano')].join('\n'), []);
  check('1.21 linha fora do formato reprova', !malformed.ok && malformed.bad === 1, malformed);
}

// ---------- Memória privada perguntada ao sistema (1.7.2, src/main/procmem.js) ----------
(async () => {
  let P = null;
  try {
    P = require(path.join(root, 'src', 'main', 'procmem.js'));
  } catch (e) {
    check('2.0 carregar src/main/procmem.js', false, e.message);
  }
  if (P) {
    // Cabeçalho do top com números e o nosso pid no meio: só as linhas da tabela contam
    const top = 'Processes: 612 total, 3 running\n2026/12/23 15:59:39\nPhysMem: 23G used (2103M wired), 214M unused.\n\nPID    MEM\n16461  45M \n16249  7857K\n15953  489M+\n15928* 1.5G-\n15920  2048B\n700    N/A\n';
    const parsed = P.parseTop(top);
    check('2.1 top: K, M, G com casa, B, "+", "-" e "*"', parsed.size === 5 && parsed.get(16461) === 45 * 1024 && parsed.get(16249) === 7857 && parsed.get(15953) === 489 * 1024 && parsed.get(15928) === 1.5 * 1024 * 1024 && parsed.get(15920) === 2, [...parsed]);
    check('2.2 top vazio ou estranho', P.parseTop('').size === 0 && P.parseTop(null).size === 0 && P.parseTop('top: invalid argument').size === 0);
    check('2.3 /proc status: RssAnon + VmSwap', P.parseStatus('Name:\tpalette\nVmRSS:\t  300000 kB\nRssAnon:\t  180000 kB\nRssFile:\t  120000 kB\nVmSwap:\t    2000 kB\n') === 182000);
    check('2.4 /proc status sem VmSwap, sem RssAnon e vazio', P.parseStatus('RssAnon:\t  10 kB\n') === 10 && P.parseStatus('VmRSS:\t 5 kB\n') === null && P.parseStatus('') === null);
    const asked = [];
    const mac = await P.privateMemory([16461, 0, null, 16461, 999, 15953], { platform: 'darwin', readTop: async (pids) => { asked.push(pids); return top; } });
    check('2.5 macOS: um top só, sem repetidos nem pid zero; o que não veio fica de fora', JSON.stringify(asked) === '[[16461,999,15953]]' && mac.size === 2 && mac.get(15953) === 489 * 1024 && !mac.has(999), { asked, mac: [...mac] });
    const linux = await P.privateMemory([10, 11], { platform: 'linux', readStatus: async (pid) => { if (pid === 11) throw new Error('ENOENT'); return 'RssAnon:\t 7000 kB\nVmSwap:\t 24 kB\n'; } });
    check('2.6 Linux: processo que sumiu não derruba os outros', linux.size === 1 && linux.get(10) === 7024, [...linux]);
    const win = await P.privateMemory([3, 4], { platform: 'win32', metrics: [{ pid: 3, memory: { workingSetSize: 90, privateBytes: 55 } }, { pid: 4, memory: { workingSetSize: 90 } }, { pid: 5, memory: { privateBytes: 1 } }] });
    check('2.7 Windows: privateBytes do getAppMetrics', win.size === 1 && win.get(3) === 55, [...win]);
    const broken = await P.privateMemory([1], { platform: 'darwin', readTop: async () => { throw new Error('x'); } });
    const none = await P.privateMemory([], { platform: 'darwin', readTop: async () => { throw new Error('não era para chamar'); } });
    check('2.8 falha do sistema e nenhuma conta: mapa vazio, sem erro', broken.size === 0 && none.size === 0);
    if (process.platform === 'darwin' || process.platform === 'linux') {
      const t0 = Date.now();
      const own = (await P.privateMemory([process.pid])).get(process.pid);
      check('2.9 o próprio processo, de verdade, em até 8 s', own > 1024 && own < 4 * 1024 * 1024 && Date.now() - t0 < 8000, { own, ms: Date.now() - t0 });
    }
    // A linha com o privado do sistema e a página sem responder passa na conferência do smoke
    const silent = M.formatMemoryLine({ accounts: [{ pos: 1, service: 'whatsapp', pid: 9, privateKB: 489 * 1024, framePids: [], mem: null }, { pos: 2, service: 'telegram', pid: 8, privateKB: null, framePids: [], mem: null }], platform: 'darwin' });
    check('2.10 página sem resposta ainda mostra o privado', silent.includes('| wa#1 privado=489 sem-resposta tela=') && silent.includes('| tg#2 privado=- sem-resposta tela=') && M.MEMORY_LINE_RE.test(silent), silent);
  }
  console.log(`memory-test: ${passed} PASS, ${failed} FAIL`);
  process.exit(failed ? 1 : 0);
})();
