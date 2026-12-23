'use strict';
// Memória (1.7), sem Electron (testado por scripts/memory-test.js):
// - formatMemoryLine: a linha "memória:" do calls.log — só números, a posição da conta na barra (wa#1, tg#3…) e
//   códigos; nunca nome, endereço, URL nem título. Diz de onde vem cada número: o privado de cada conta (procmem.js,
//   perguntado ao sistema) e do main (process.getProcessMemoryInfo) — ≈ a coluna "Memória" do Monitor de Atividade no
//   macOS — e o RSS do motor, da GPU, da
//   rede, da barra e dos processos que não são de nenhuma conta (app.getAppMetrics: no macOS e no Linux é RSS, por isso
//   o "(rss)"; no Windows o privateBytes, "(priv)").
// - checkMemoryLines: a conferência do smoke (formato e nenhum nome de conta).

/** Abreviação do serviço na linha: o mesmo prefixo da partition (wa, tg, ol, ml). */
const SVC = { whatsapp: 'wa', telegram: 'tg', outlook: 'ol', mail: 'ml' };
const svcCode = (service) => SVC[service] || 'wa';

/** KB (como o Electron devolve) → MB inteiro; null se o número não presta. */
const mb = (kb) => (Number.isFinite(kb) && kb >= 0 && kb < 1e10 ? Math.round(kb / 1024) : null);
const show = (value) => (value == null ? '-' : String(value));
const yes = (flag) => (flag ? 'sim' : 'não');

/** Memória de um processo do getAppMetrics: privateBytes no Windows, RSS nos outros; com o rótulo. */
function metricMB(metric, platform) {
  const m = (metric && metric.memory) || {};
  if (platform === 'win32' && Number.isFinite(m.privateBytes)) return { value: mb(m.privateBytes), label: 'priv' };
  return { value: mb(m.workingSetSize), label: 'rss' };
}

/** Nome curto e sem maiúsculas do tipo de um processo que não é de nenhuma conta (tab, audio, storage, zygote…). */
function shortType(metric) {
  const type = String((metric && metric.type) || 'unknown').toLowerCase();
  if (type === 'utility') {
    const service = String(metric.serviceName || metric.name || '').toLowerCase();
    const head = ((/^([a-z0-9_]+)\./.exec(service) || [])[1] || service).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    return head ? head.slice(0, 24) : 'utility';
  }
  return type.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'unknown';
}

const isNetwork = (metric) => metric && metric.type === 'Utility' && /^network\./i.test(String(metric.serviceName || ''));

/** Segundos com uma casa (o maior intervalo do poll de 1 s do preload). */
const seconds = (ms) => (Number.isFinite(ms) && ms > 0 ? (Math.round(ms / 100) / 10).toFixed(1) : null);

/**
 * A linha "memória:". Entradas (todas opcionais menos accounts):
 *   reason      código ASCII (intervalo, inicio, acordou, desbloqueou, smoke)
 *   uptimeMin   minutos desde que o app abriu
 *   mainKB      privado do main (process.getProcessMemoryInfo().private)
 *   motor       { pid, rss (bytes) } do motor de e-mail, ou null (sem conta de e-mail o motor nem existe)
 *   metrics     app.getAppMetrics()
 *   shellPid    processo da barra lateral
 *   windowPids  [{ pid, owner }] processos de outras janelas (owner = posição da conta dona: pop-out, janela do Outlook;
 *               null = do app, como a janelinha de chamada)
 *   accounts    [{ pos, service, active, shown, hidden, pid, privateKB, framePids, mem: { heapUsed, heapTotal, blink,
 *               pollMax } | null }] na ordem da barra
 *   a11y        app.isAccessibilitySupportEnabled()
 *   platform    process.platform
 */
function formatMemoryLine({ reason = 'intervalo', uptimeMin = null, mainKB = null, motor = null, metrics = [], shellPid = 0, windowPids = [], accounts = [], workers = [], a11y = false, platform = process.platform } = {}) {
  const list = Array.isArray(metrics) ? metrics : [];
  const byPid = new Map(list.map((m) => [m.pid, m]));
  const known = new Set();
  const head = [`motivo=${String(reason).replace(/[^a-z0-9-]/g, '').slice(0, 20) || 'intervalo'}`];
  if (Number.isFinite(uptimeMin)) head.push(`aberto=${Math.max(0, Math.round(uptimeMin))}`);
  const browser = list.find((m) => m.type === 'Browser');
  if (browser) known.add(browser.pid);
  head.push(`main=${show(mb(mainKB))}`);
  if (motor && Number.isInteger(motor.pid) && motor.pid > 0) {
    known.add(motor.pid);
    const fromMetrics = byPid.get(motor.pid);
    const value = Number.isFinite(motor.rss) && motor.rss >= 0 ? Math.round(motor.rss / 1048576) : fromMetrics ? metricMB(fromMetrics, platform).value : null;
    head.push(`motor=${show(value)}(rss)`);
  } else head.push('motor=-');
  const gpu = list.filter((m) => m.type === 'GPU');
  for (const m of gpu) known.add(m.pid);
  const sum = (items) => {
    if (!items.length) return null;
    const parts = items.map((m) => metricMB(m, platform));
    return { value: parts.reduce((n, p) => n + (p.value || 0), 0), label: parts[0].label };
  };
  const gpuMB = sum(gpu);
  head.push(gpuMB ? `gpu=${gpuMB.value}(${gpuMB.label})` : 'gpu=-');
  const net = list.filter(isNetwork);
  for (const m of net) known.add(m.pid);
  const netMB = sum(net);
  head.push(netMB ? `rede=${netMB.value}(${netMB.label})` : 'rede=-');
  const shell = shellPid ? byPid.get(shellPid) : null;
  if (shellPid) known.add(shellPid);
  if (shell) {
    const s = metricMB(shell, platform);
    head.push(`barra=${show(s.value)}(${s.label})`);
  } else head.push('barra=-');
  head.push(`a11y=${yes(a11y)}`);

  const parts = [head.join(' ')];
  const extra = []; // processos de quadros de outro site (iframes) e janelas: atribuídos à conta, mas fora do número dela
  for (const account of Array.isArray(accounts) ? accounts : []) {
    const tag = `${svcCode(account.service)}#${Math.max(0, Math.floor(Number(account.pos) || 0))}`;
    const fields = [tag];
    const mem = account.mem;
    if (!account.pid) fields.push('sem-processo');
    else fields.push(`privado=${show(mb(account.privateKB))}`); // do sistema: vale também quando a página não responde
    if (account.pid && !mem) fields.push('sem-resposta');
    else if (mem) {
      fields.push(`v8=${show(mb(mem.heapUsed))}/${show(mb(mem.heapTotal))}`);
      fields.push(`blink=${show(mb(mem.blink))}`);
    }
    fields.push(`tela=${yes(account.active)}`, `mostrada=${yes(account.shown)}`, `escondida=${yes(account.hidden)}`);
    if (mem && account.service !== 'mail' && seconds(mem.pollMax)) fields.push(`poll=${seconds(mem.pollMax)}`);
    if (account.pid) known.add(account.pid);
    for (const pid of Array.isArray(account.framePids) ? account.framePids : []) {
      if (!pid || known.has(pid)) continue;
      known.add(pid);
      extra.push({ pid, kind: `iframe.${tag}` });
    }
    parts.push(fields.join(' '));
  }
  for (const w of Array.isArray(windowPids) ? windowPids : []) {
    if (!w || !w.pid || known.has(w.pid)) continue;
    known.add(w.pid);
    extra.push({ pid: w.pid, kind: w.owner ? `janela.${w.owner}` : 'janela' });
  }
  const others = [];
  let label = platform === 'win32' ? 'priv' : 'rss';
  for (const { pid, kind } of extra) {
    const m = byPid.get(pid);
    if (!m) continue;
    const v = metricMB(m, platform);
    label = v.label;
    others.push(`${kind}:${show(v.value)}`);
  }
  // Renderers sem página nem janela conhecida: com tantos quantos os service workers em processo próprio (workers =
  // abreviação do serviço de cada um), são eles — "sw.wa"; senão ficam "tab" (o Electron não dá o pid do worker)
  const unknownTabs = list.filter((m) => !known.has(m.pid) && m.type === 'Tab');
  const sw = Array.isArray(workers) ? workers.map((w) => String(w).replace(/[^a-z]/g, '').slice(0, 4)) : [];
  const swLabel = unknownTabs.length && unknownTabs.length === sw.length ? (new Set(sw).size === 1 ? `sw.${sw[0] || 'x'}` : 'sw') : null;
  for (const m of list) {
    if (known.has(m.pid)) continue;
    const v = metricMB(m, platform);
    label = v.label;
    others.push(`${m.type === 'Tab' && swLabel ? swLabel : shortType(m)}:${show(v.value)}`);
  }
  parts.push(`${others.length ? `outros=${others.join(',')}(${label})` : 'outros=-'} sw=${sw.length}`);
  return `memória: ${parts.join(' | ')}`;
}

/** Formato da linha: só minúsculas sem acento (fora o "ã" de "não"), dígitos e a pontuação dos campos. */
const MEMORY_LINE_RE = /^memória: [a-z0-9#=/(),|:. ã-]+$/;

/**
 * Conferência do smoke: as linhas "memória:" do calls.log (texto inteiro, com o carimbo de hora na frente) casam com o
 * formato e não trazem nenhum dos nomes de conta dados. Devolve { lines, ok, bad, named }.
 */
function checkMemoryLines(logText, names = []) {
  const lines = String(logText || '')
    .split('\n')
    .map((l) => l.replace(/^\S+ /, ''))
    .filter((l) => l.startsWith('memória: '));
  const lowered = names.map((n) => String(n || '').trim().toLowerCase()).filter((n) => n.length >= 3);
  const bad = lines.filter((l) => !MEMORY_LINE_RE.test(l)).length;
  const named = lines.filter((l) => lowered.some((n) => l.toLowerCase().includes(n))).length;
  const withAccount = lines.filter((l) => /\| (wa|tg|ol|ml)#\d+ /.test(l)).length;
  return { lines: lines.length, withAccount, bad, named, ok: lines.length > 0 && withAccount > 0 && bad === 0 && named === 0 };
}

module.exports = { formatMemoryLine, checkMemoryLines, MEMORY_LINE_RE, svcCode, shortType };
