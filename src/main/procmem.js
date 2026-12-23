'use strict';
// Memória privada de cada processo, perguntada ao sistema (1.7.2), sem Electron (testado por scripts/memory-test.js).
// Até a 1.7.1 cada página respondia com process.getProcessMemoryInfo(). No app de verdade isso nunca respondia: o pedido
// vira um "memory dump" do Chromium, que passa por todos os threads da página, e basta um worker dela parado num
// Atomics.wait (WebAssembly com threads) ou num laço para o dump ficar 15 s preso e falhar ("Failed to create memory
// dump"). O smoke não pegava porque as contas dele nunca entram. O sistema dá o mesmo número sem falar com a página:
//   macOS    /usr/bin/top, coluna MEM (phys_footprint = a coluna "Memória" do Monitor de Atividade)
//   Linux    /proc/<pid>/status, RssAnon + VmSwap (a mesma conta do Chromium)
//   Windows  privateBytes do app.getAppMetrics()
const fs = require('node:fs');
const { execFile } = require('node:child_process');

const TOP_TIMEOUT_MS = 8000;
const UNIT_KB = { B: 1 / 1024, K: 1, M: 1024, G: 1024 * 1024, T: 1024 * 1024 * 1024 };

/** Saída do `top -l 1 -stats pid,mem` → Map pid → KB ("7857K", "489M", "1.2G", com "+" ou "-" no fim). */
function parseTop(text) {
  const out = new Map();
  for (const line of String(text || '').split('\n')) {
    const m = /^\s*(\d+)\*?\s+(\d+(?:[.,]\d+)?)([BKMGT])[+-]?\s*$/.exec(line);
    if (m) out.set(Number(m[1]), Math.round(Number(m[2].replace(',', '.')) * UNIT_KB[m[3]]));
  }
  return out;
}

/** /proc/<pid>/status → KB privados (RssAnon + VmSwap); null sem o RssAnon. */
function parseStatus(text) {
  const field = (name) => {
    const m = new RegExp(`^${name}:\\s+(\\d+) kB$`, 'm').exec(String(text || ''));
    return m ? Number(m[1]) : null;
  };
  const anon = field('RssAnon');
  return anon == null ? null : anon + (field('VmSwap') || 0);
}

const topOutput = (pids) =>
  new Promise((resolve) => {
    const args = ['-l', '1', '-stats', 'pid,mem', ...pids.flatMap((pid) => ['-pid', String(pid)])];
    execFile('/usr/bin/top', args, { timeout: TOP_TIMEOUT_MS, env: { LC_ALL: 'C' }, maxBuffer: 1024 * 1024 }, (error, stdout) => resolve(error ? '' : stdout));
  });

/** Map pid → KB privados dos processos dados; o que o sistema não disser fica de fora. Nunca lança. */
async function privateMemory(pids, { platform = process.platform, metrics = [], readTop = topOutput, readStatus = (pid) => fs.promises.readFile(`/proc/${pid}/status`, 'utf8') } = {}) {
  const wanted = [...new Set((Array.isArray(pids) ? pids : []).filter((pid) => Number.isInteger(pid) && pid > 0))];
  const out = new Map();
  if (!wanted.length) return out;
  try {
    if (platform === 'darwin') {
      const all = parseTop(await readTop(wanted));
      for (const pid of wanted) if (all.has(pid)) out.set(pid, all.get(pid));
    } else if (platform === 'win32') {
      for (const m of Array.isArray(metrics) ? metrics : []) {
        const kb = m && m.memory && m.memory.privateBytes;
        if (wanted.includes(m.pid) && Number.isFinite(kb)) out.set(m.pid, kb);
      }
    } else {
      await Promise.all(
        wanted.map(async (pid) => {
          const kb = parseStatus(await readStatus(pid).catch(() => ''));
          if (kb != null) out.set(pid, kb);
        }),
      );
    }
  } catch {
    // sem o número: a linha mostra "privado=-"
  }
  return out;
}

module.exports = { privateMemory, parseTop, parseStatus };
