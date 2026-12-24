'use strict';
// Larguras dos painéis da tela de e-mail (1.8): settings.mailPaneWidths = { folders, list }, em px CSS da tela, ou null =
// a largura padrão. É do app inteiro (todas as contas de e-mail). Aqui só o formato: os limites de verdade (e o quanto
// cabe na janela) são da tela, que nunca muda a medida guardada por a janela estar pequena.

const PANE_KEYS = ['folders', 'list'];
const MIN = 100;
const MAX = 1000;

const isPaneWidth = (v) => Number.isInteger(v) && v >= MIN && v <= MAX;

/** O que está guardado (ou veio de um palette.json mexido) → { folders, list } com px inteiros ou null. */
function cleanPaneWidths(value) {
  const from = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const out = {};
  for (const key of PANE_KEYS) out[key] = isPaneWidth(from[key]) ? from[key] : null;
  return out;
}

/** Pedido da tela: uma ou as duas larguras, cada uma px inteiro ou null. → só as que vieram, ou null se algo não serve. */
function paneWidthsPatch(p) {
  const out = {};
  for (const key of PANE_KEYS) {
    if (!p || !Object.hasOwn(p, key)) continue;
    if (p[key] !== null && !isPaneWidth(p[key])) return null;
    out[key] = p[key];
  }
  return Object.keys(out).length ? out : null;
}

module.exports = { cleanPaneWidths, paneWidthsPatch };
