'use strict';
// Corretor ortográfico (1.7.0), sem Electron (testado por scripts/spell-test.js): a migração do padrão antigo e a escolha
// dos idiomas aplicados à sessão de cada conta (src/main/wa-session.js). Só Windows/Linux: no macOS o corretor é o do
// sistema e o app não escolhe idioma.

// Padrão até a 1.6.0: com português e inglês juntos o Hunspell mistura as sugestões e a primeira costuma ser inglesa
// ("nao" → "nap", "não"…).
const OLD_DEFAULT = 'pt-BR,en-US';

/**
 * 1.7.0: quem ainda tem exatamente o padrão antigo (pt-BR + en-US, nessa ordem) passa a só português, uma vez (a marca
 * spellPtOnly fica gravada); qualquer outra lista — escolha feita em Configurações — fica como está. Devolve as
 * configurações a gravar, ou null se já migrou. Sem a chave spellLanguages nada muda aqui: a Store mescla os padrões
 * (DEFAULT_SPELL_LANGUAGES, só pt-BR).
 */
function migrateSpellSettings(settings) {
  const current = settings && typeof settings === 'object' ? settings : {};
  if (current.spellPtOnly) return null;
  const oldDefault = Array.isArray(current.spellLanguages) && current.spellLanguages.join(',') === OLD_DEFAULT;
  return { ...current, ...(oldDefault ? { spellLanguages: ['pt-BR'] } : {}), spellPtOnly: true };
}

/** Corretor ligado? Nenhum idioma marcado em Configurações = desligado (até a 1.6.0 caía para o inglês). */
function spellEnabled(languages) {
  return (Array.isArray(languages) ? languages : ['pt-BR']).length > 0;
}

/**
 * Os idiomas a aplicar (corretor ligado): os marcados que o Chromium tem; se nenhum, português (ou inglês, se nem
 * português houver). Lista inválida = só português.
 */
function spellLanguagesFor(languages, available) {
  const list = Array.isArray(languages) ? languages : ['pt-BR'];
  const have = new Set(Array.isArray(available) ? available : []);
  const wanted = list.filter((l) => have.has(l));
  return wanted.length ? wanted : [have.has('pt-BR') ? 'pt-BR' : 'en-US'];
}

module.exports = { migrateSpellSettings, spellEnabled, spellLanguagesFor, OLD_DEFAULT };
