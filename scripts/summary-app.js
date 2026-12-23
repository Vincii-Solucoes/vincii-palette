'use strict';
// Resumo das conferências do app no smoke (1.7): memória (mem*), conta escondida de verdade (trueHide*, com a ligação em
// curso) e corretor (Windows/Linux). A lista do que é obrigatório vem do próprio smoke.json (info.required, montada pelo
// runSmoke do main.js antes de qualquer etapa e gravada no fim, com o resto; o scripts/smoke.js apaga o smoke.json da
// rodada anterior antes de abrir o app): parte que falta, conferência ausente ou false reprovam. De cada uma que falhou
// sai, quando há, uma linha com o detalhe gravado (DETAIL; o do trueHideInCallTg vem do info.telegram.inCall).
//   node scripts/summary-app.js smoke.nosync/smoke.json           (o npm run smoke já chama no fim)
//   node scripts/summary-app.js <smoke.json> --mail               também o e-mail, pelo scripts/mail-test/summary.js
//   (no contêiner Linux, sem Node, o fim do scripts/linux-test/run-smoke.sh faz a mesma conta em Python)
// Código de saída: 0 tudo certo, 1 alguma parte/conferência faltou ou falhou, 2 sem smoke.json legível ou sem a lista.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

// Os campos de uma fase da ligação em curso do Telegram que decidem o inCall.ok (o resto do hideInfo fica no smoke.json)
const PHASE = ['swapped', 'trueHidden', 'throttled', 'keepAwake', 'inCall', 'ok'];
const pick = (obj, keys) => (obj && typeof obj === 'object' ? Object.fromEntries(keys.filter((k) => k in obj).map((k) => [k, obj[k]])) : obj);

// Onde olhar o detalhe de uma conferência que falhou: a chave dentro da parte do smoke.json ou, para o que fica fora
// dela, uma função (data da parte, info inteiro) => o detalhe (undefined = sem linha). O detalhe de uma função vai com
// até DETAIL_FN_MAX caracteres (ela já escolhe o que mostrar); o de uma chave, com 160
const DETAIL = {
  trueHideThrottled: 'withModal',
  trueHideTimers: 'timers',
  trueHideTimerAlign: 'timers',
  trueHideCall: 'call',
  trueHideNotify: 'notify',
  trueHideBack: 'back',
  trueHideTrim: 'trim',
  trueHideWake: 'wake',
  trueHideInCall: 'inCall',
  // gravada em trueHide.checks pelo runSmoke a partir do info.telegram.inCall.ok (smokeTelegram): as duas fases com a
  // conta fora da tela — o popup aberto (during) e o popup fechado no X com body.is-calling (closedPopup) —, antes
  // delas os outros passos que reprovaram (falhou). Se o smokeTelegram lançou, o erro dele
  trueHideInCallTg: (data, info) => {
    const tg = info && info.telegram && typeof info.telegram === 'object' ? info.telegram : null;
    const inCall = tg && tg.inCall;
    if (!inCall || typeof inCall !== 'object') return tg && tg.erro ? { erro: String(tg.erro).split('\n')[0] } : undefined;
    const steps = ['atRest', 'ringing', 'accepted', 'popupStays', 'again'].filter((k) => inCall[k] === false);
    if (inCall.audible === true) steps.push('audible');
    if (inCall.after && inCall.after.inCall === true) steps.push('after.inCall');
    if (!steps.length && inCall.during === undefined && inCall.closedPopup === undefined) return undefined;
    return { ...(steps.length ? { falhou: steps } : {}), during: pick(inCall.during, PHASE), closedPopup: pick(inCall.closedPopup, PHASE) };
  },
  // a carga fora da tela com o Web K de verdade (info.telegram.bootHidden, gravada pelo runSmoke como a de cima)
  trueHideBootTg: (data, info) => {
    const tg = info && info.telegram && typeof info.telegram === 'object' ? info.telegram : null;
    return tg && tg.bootHidden ? tg.bootHidden : tg && tg.erro ? { erro: String(tg.erro).split('\n')[0] } : undefined;
  },
  memAccounts: 'line',
  memWorkers: 'workers',
  memLine: 'lines',
};
const DETAIL_FN_MAX = 320;

const short = (value, max = 160) => {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text && text.length > max ? `${text.slice(0, max)}…` : text;
};

/** O detalhe de uma conferência que falhou (undefined = sem linha). Uma função que lança não derruba o resumo. */
function detailOf(key, data, info) {
  const where = DETAIL[key];
  if (typeof where === 'function') {
    try {
      const value = where(data, info);
      return value === undefined || value === null ? undefined : short(value, DETAIL_FN_MAX);
    } catch (e) {
      return `(detalhe ilegível: ${e.message})`;
    }
  }
  return where && data[where] !== undefined ? short(data[where]) : undefined;
}

/** Confere as partes do app. Devolve { ok, lines, failed: [parte.chave], missing: [parte ou parte.chave] }. */
function summarize(info) {
  const lines = [];
  const failed = [];
  const missing = [];
  const required = info && info.required;
  if (!required || typeof required !== 'object' || Array.isArray(required)) {
    return { ok: false, noList: true, lines: ['smoke.json sem a lista do que é obrigatório (info.required): é de antes da 1.7.0, só do e-mail, ou o runSmoke nem começou'], failed, missing };
  }
  for (const [part, list] of Object.entries(required)) {
    if (!Array.isArray(list)) {
      lines.push(`=== ${part}: lista inválida no smoke.json`);
      missing.push(part);
      continue;
    }
    const data = info[part];
    if (!list.length) {
      lines.push(`=== ${part}: não se aplica${data && data.platform ? ` (${data.platform})` : ''}`);
      continue;
    }
    if (!data || typeof data !== 'object') {
      lines.push(`=== FALTOU ${part} (a etapa não rodou ou não gravou)`);
      missing.push(part);
      continue;
    }
    const checks = data.checks && typeof data.checks === 'object' ? data.checks : {};
    const absent = list.filter((key) => !(key in checks));
    const bad = Object.keys(checks).filter((key) => !checks[key]);
    const total = new Set([...list, ...Object.keys(checks)]).size;
    lines.push(`=== ${part}: ${total - absent.length - bad.length} de ${total} conferências ok${bad.length ? ` — FALHOU ${bad.join(', ')}` : ''}${absent.length ? ` — AUSENTE ${absent.join(', ')}` : ''}`);
    for (const key of bad) {
      const detail = detailOf(key, data, info);
      if (detail !== undefined) lines.push(`  ${key}: ${detail}`);
    }
    if (data.erro) lines.push(`  ERRO: ${String(data.erro).split('\n')[0]}`);
    failed.push(...bad.map((key) => `${part}.${key}`));
    missing.push(...absent.map((key) => `${part}.${key}`));
    if (data.erro && !bad.length && !absent.length) failed.push(`${part}.erro`);
  }
  return { ok: !failed.length && !missing.length, lines, failed, missing };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const file = args.find((a) => !a.startsWith('--'));
  const withMail = args.includes('--mail');
  let info;
  try {
    info = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    console.log(`sem smoke.json legível (${file}): ${e.message}`);
    process.exit(2);
  }
  const result = summarize(info);
  console.log('App (memória, conta escondida, corretor):');
  for (const line of result.lines) console.log(line);
  let code = result.noList ? 2 : result.ok ? 0 : 1;
  if (withMail) {
    const mail = spawnSync(process.execPath, [path.join(__dirname, 'mail-test', 'summary.js'), file], { stdio: 'inherit', env: process.env });
    const mailCode = mail.status ?? 1;
    if (!code) code = mailCode;
  }
  process.exit(code);
}

module.exports = { summarize };
