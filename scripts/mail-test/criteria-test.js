'use strict';
// Critérios de busca do motor (src/mail/criteria.js) e os campos novos do resumo (src/mail/parse.js), sem servidor:
// filtros válidos e recusados, a consulta montada para cada combinação COMPILADA pelo searchCompiler do próprio
// imapflow (o que vai no fio) e conferida por um avaliador de SEARCH em mensagens inventadas — texto e contato num
// SEARCH só têm de dar o E dos dois, nunca o OU —, os critérios de conversa e os campos de conversa/etiquetas do resumo.
//   node scripts/mail-test/criteria-test.js
//   ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron scripts/mail-test/criteria-test.js
// O período com WITHIN (YOUNGER/OLDER) é conferido no fuso da máquina e também com TZ=America/Sao_Paulo e TZ=Asia/Tokyo.
// A seção 5 confere as combinações que a barra de filtros da 1.6.0 monta (filtro sem texto, os sete juntos, "até" incluído);
// a 6, a conferência do resultado no motor (contato pelo endereço exato, também em Cco; marcas que mudaram).
//   MAIL_CRITERIA_ROOT=<pasta com src/>   testa outra versão
// Imprime PASS/FAIL por conferência; código de saída ≠ 0 se alguma falhar. Leva menos de 1 s.
const path = require('node:path');

const ROOT = path.resolve(process.env.MAIL_CRITERIA_ROOT || path.join(__dirname, '..', '..'));
const criteria = require(path.join(ROOT, 'src', 'mail', 'criteria.js'));
const P = require(path.join(ROOT, 'src', 'mail', 'parse.js'));
const { isValidAddress } = require(path.join(ROOT, 'src', 'mail', 'compose.js'));
const { searchCompiler } = require('imapflow/lib/search-compiler.js');

const failures = [];
function check(name, ok, detail) {
  const text = detail === undefined ? '' : ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`.slice(0, 400);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${text}`);
  if (!ok) failures.push(name);
  return !!ok;
}

// ---------- compilar como o imapflow manda ----------
function connection(caps = []) {
  return { capabilities: new Map(caps.map((c) => [c, true])), enabled: new Set(), id: 'teste' };
}
/** Atributos do searchCompiler → tokens (listas aninhadas = parênteses). */
function tokens(attrs) {
  return attrs.map((a) => (Array.isArray(a) ? tokens(a) : a.type === 'LITERAL' ? { literal: a.value.toString('utf8') } : a.value));
}
function render(list) {
  return list.map((t) => (Array.isArray(t) ? `(${render(t)})` : typeof t === 'object' ? `{${t.literal}}` : /[\s()"]/.test(t) || t === '' ? JSON.stringify(t) : t)).join(' ');
}
function compile(query, caps) {
  return tokens(searchCompiler(connection(caps), query));
}

// ---------- avaliador de SEARCH (o que o servidor faria) ----------
const MONTHS = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
const imapDay = (s) => {
  const [d, m, y] = String(s).split('-');
  return Date.UTC(Number(y), MONTHS[m], Number(d));
};
const inSet = (n, set) =>
  String(set)
    .split(',')
    .some((part) => {
      const [a, b] = part.split(':').map(Number);
      return b === undefined ? n === a : n >= Math.min(a, b) && n <= Math.max(a, b);
    });
const val = (t) => (typeof t === 'object' && t && 'literal' in t ? t.literal : t);
const has = (field, needle) => String(field || '').toLowerCase().includes(String(needle).toLowerCase());

/** Avalia a lista de tokens (E de todas as chaves) numa mensagem inventada. */
function matches(list, msg) {
  let i = 0;
  const key = () => {
    const t = list[i++];
    if (Array.isArray(t)) return matches(t, msg);
    const k = String(t).toUpperCase();
    switch (k) {
      case 'CHARSET':
        i++;
        return true;
      case 'ALL':
        return true;
      case 'SEEN':
        return !!msg.seen;
      case 'UNSEEN':
        return !msg.seen;
      case 'FLAGGED':
        return !!msg.flagged;
      case 'KEYWORD':
        return (msg.keywords || []).includes(val(list[i++]));
      case 'SUBJECT':
      case 'FROM':
      case 'TO':
      case 'CC':
      case 'BCC':
      case 'BODY':
        return has(msg[k.toLowerCase()], val(list[i++]));
      case 'HEADER': {
        const name = String(val(list[i++])).toLowerCase();
        return has((msg.headers || {})[name], val(list[i++]));
      }
      case 'UID':
        return inSet(msg.uid, val(list[i++]));
      case 'SINCE':
        return msg.date >= imapDay(val(list[i++]));
      case 'BEFORE':
        return msg.date < imapDay(val(list[i++]));
      case 'X-GM-RAW':
        return val(list[i++]) === 'has:attachment' && !!msg.attachment;
      case 'THREADID':
      case 'X-GM-THRID':
        return msg.thread === val(list[i++]);
      case 'NOT':
        return !key();
      case 'OR': {
        const a = key();
        const b = key();
        return a || b;
      }
      default:
        throw new Error(`chave desconhecida no avaliador: ${k}`);
    }
  };
  let ok = true;
  while (i < list.length) ok = key() && ok;
  return ok;
}
const run = (built, msgs, caps) => {
  const list = compile(built.query, caps);
  return msgs.filter((m) => matches(list, m)).map((m) => m.uid);
};
/** O que o motor mostra: as do servidor que passam na conferência (anexo pela BODYSTRUCTURE, aqui o campo attachment). */
const runChecked = (built, msgs, caps) => run(built, msgs, caps).filter((uid) => !built.attachmentsCheck || msgs.find((m) => m.uid === uid).attachment);

const DAY = 24 * 60 * 60 * 1000;
const day = (s) => Date.UTC(...s.split('-').map((n, i) => Number(n) - (i === 1 ? 1 : 0)));
// Caixa inventada
const MSGS = [
  { uid: 1, subject: 'Orçamento da obra', from: 'ana@palette.test', to: 'bruno@palette.test', cc: '', body: 'segue', seen: true, date: day('2026-11-01') },
  { uid: 2, subject: 'Relatório mensal', from: 'carla@exemplo.com', to: 'ana@palette.test', cc: 'bruno@palette.test', body: 'orçamento anexo', seen: false, date: day('2026-11-10'), headers: { 'content-type': 'multipart/mixed; boundary=x' }, attachment: true },
  { uid: 3, subject: 'Orçamento revisto', from: 'carla@exemplo.com', to: 'ana@palette.test', cc: '', body: '', seen: false, flagged: true, date: day('2026-11-20'), keywords: ['palette_trabalho'] },
  { uid: 4, subject: 'Almoço', from: 'bruno@palette.test', to: 'ana@palette.test', cc: '', body: 'orçamento? não', seen: true, date: day('2026-12-01'), keywords: ['palette_trabalho'] },
  { uid: 5, subject: 'Re: Orçamento da obra', from: 'bruno@palette.test', to: 'ana@palette.test', cc: '', body: '', seen: false, date: day('2026-12-02'), headers: { 'content-type': 'multipart/alternative' } },
  { uid: 6, subject: 'Convite', from: 'diego@exemplo.com', to: 'ana@palette.test', cc: 'carla@exemplo.com', body: 'orçamento', seen: true, date: day('2026-12-03'), headers: { 'content-type': 'multipart/mixed' }, attachment: true },
];

function filtersCase() {
  console.log('== 1. filtros (normalizeFilters / validate)');
  const ok = (v) => criteria.normalizeFilters(v, { isAddress: isValidAddress });
  const now = Date.now();
  const today = new Date(now).toISOString().slice(0, 10);
  check('sem filtros = {}', JSON.stringify(ok(undefined)) === '{"filters":{}}' && JSON.stringify(ok(null)) === '{"filters":{}}');
  const all = ok({ unseen: true, flagged: true, attachments: true, keyword: 'palette_trabalho', contact: ' bruno@palette.test ', since: '2026-11-01', before: today });
  check('todos os filtros válidos juntos (contato aparado)', !all.error && all.filters.contact === 'bruno@palette.test' && Object.keys(all.filters).length === 7, all);
  const bad = [
    ['etiqueta com espaço', { keyword: 'foo bar' }],
    ['etiqueta \\Seen', { keyword: '\\Seen' }],
    ['etiqueta com parêntese', { keyword: 'palette_x)' }],
    ['etiqueta maiúscula', { keyword: 'palette_X' }],
    ['etiqueta longa', { keyword: `palette_${'a'.repeat(41)}` }],
    ['contato com aspas', { contact: 'a"b@x.com' }],
    ['contato sem domínio', { contact: 'ana' }],
    ['contato longo', { contact: `${'a'.repeat(250)}@x.com` }],
    ['data 2026-13-40', { since: '2026-13-40' }],
    ['data 2026-02-30', { since: '2026-02-30' }],
    ['data antes de 1990', { since: '1989-12-31' }],
    ['data muito no futuro', { before: '2099-01-01' }],
    ['data sem zeros', { since: '2026-1-5' }],
    ['since depois de before', { since: '2026-12-01', before: '2026-11-01' }],
    ['since igual a before', { since: '2026-12-01', before: '2026-12-01' }],
    ['chave desconhecida', { zzz: true }],
    ['__proto__', JSON.parse('{"__proto__": {"unseen": true}}')],
    ['unseen: false', { unseen: false }],
    ['flagged: "true"', { flagged: 'true' }],
    ['lista', [{ unseen: true }]],
    ['objeto Date', new Date()],
  ];
  const wrong = bad.filter(([, v]) => !ok(v).error).map(([name]) => name);
  check(`${bad.length} combinações inválidas recusadas`, !wrong.length, wrong);
  check('texto: controles viram espaço, 200 é o máximo', criteria.cleanQuery(' a\u0000b ') === 'a b' && criteria.cleanQuery('x'.repeat(200)).length === 200 && criteria.cleanQuery('x'.repeat(201)) === null && criteria.cleanQuery(5) === null && criteria.cleanQuery(null) === '');
}

function searchCase() {
  console.log('== 2. busca: o que vai no fio e o que o servidor acharia');
  const b = (o) => criteria.buildSearch(o);
  let built = b({ query: 'orçamento' });
  check('só texto = OU de assunto, remetente e destinatário', JSON.stringify(run(built, MSGS)) === '[1,3,5]' && built.kinds.join() === 'text', { uids: run(built, MSGS), wire: render(compile(built.query)) });
  check('texto não ASCII vai como literal com CHARSET UTF-8', /^CHARSET UTF-8 /.test(render(compile(built.query))) && render(compile(built.query)).includes('{orçamento}'), render(compile(built.query)));
  built = b({ query: 'orçamento', body: true });
  check('texto no corpo também', JSON.stringify(run(built, MSGS)) === '[1,2,3,4,5,6]', run(built, MSGS));
  built = b({ query: 'orçamento', filters: { contact: 'bruno@palette.test' } });
  const wire = render(compile(built.query));
  check('texto + contato num SEARCH só = E dos dois (não o OU)', JSON.stringify(run(built, MSGS)) === '[1,5]', { uids: run(built, MSGS), wire });
  check('texto + contato: cada operando do OU entre parênteses', (wire.match(/\(SUBJECT /g) || []).length === 1 && (wire.match(/\((FROM|TO) \{orçamento\}/g) || []).length === 2 && !/^SEARCH/.test(wire), wire);
  built = b({ query: 'orçamento', body: true, filters: { contact: 'carla@exemplo.com' } });
  check('texto no corpo + contato (remetente ou cópia)', JSON.stringify(run(built, MSGS)) === '[2,3,6]', run(built, MSGS));
  built = b({ filters: { contact: 'bruno@palette.test' } });
  check('só contato = remetente, destinatário, cópia ou cópia oculta', JSON.stringify(run(built, MSGS)) === '[1,2,4,5]' && render(compile(built.query)) === 'OR OR FROM bruno@palette.test TO bruno@palette.test OR CC bruno@palette.test BCC bruno@palette.test', render(compile(built.query)));
  const bcc = [{ uid: 1, from: 'eu@palette.test', to: 'x@y.z', cc: '', bcc: 'bruno@palette.test' }, { uid: 2, from: 'eu@palette.test', to: 'x@y.z', cc: '', bcc: '' }];
  check('contato em cópia oculta (Enviados) entra', JSON.stringify(run(built, bcc)) === '[1]', run(built, bcc));
  built = b({ filters: { unseen: true } });
  check('não lidas = UNSEEN', render(compile(built.query)) === 'UNSEEN' && JSON.stringify(run(built, MSGS)) === '[2,3,5]', render(compile(built.query)));
  built = b({ filters: { flagged: true, keyword: 'palette_trabalho' } });
  check('estrela + etiqueta = FLAGGED E KEYWORD', render(compile(built.query)) === 'FLAGGED KEYWORD palette_trabalho' && JSON.stringify(run(built, MSGS)) === '[3]', render(compile(built.query)));
  built = b({ filters: { keyword: 'palette_trabalho', unseen: true }, query: 'orçamento' });
  check('etiqueta + não lidas + texto', JSON.stringify(run(built, MSGS)) === '[3]' && built.kinds.includes('keyword') && built.kinds.includes('text'), run(built, MSGS));
  built = b({ filters: { since: '2026-11-10', before: '2026-12-02' } });
  check('período SINCE/BEFORE no dia certo (UTC, sem pular um dia)', render(compile(built.query)) === 'SINCE 10-Nov-2026 BEFORE 02-Dec-2026' && JSON.stringify(run(built, MSGS)) === '[2,3,4]', render(compile(built.query)));
  // Com WITHIN o imapflow troca SINCE/BEFORE por YOUNGER/OLDER em segundos até o instante: tem de ser a meia-noite LOCAL
  // do dia escolhido (a UTC cortaria às 21h do dia anterior no Brasil)
  const secsTo = (y, mo, d) => Math.round((Date.now() - new Date(y, mo - 1, d).getTime()) / 1000);
  built = b({ filters: { since: '2026-11-10', before: '2026-12-02' }, within: true });
  const withinWire = render(compile(built.query, ['WITHIN']));
  const wm = /^YOUNGER (\d+) OLDER (\d+)$/.exec(withinWire);
  check('WITHIN: período vira YOUNGER/OLDER contados da meia-noite local', !!wm && Math.abs(Number(wm[1]) - secsTo(2026, 11, 10)) <= 5 && Math.abs(Number(wm[2]) - secsTo(2026, 12, 2)) <= 5, { withinWire, esperado: [secsTo(2026, 11, 10), secsTo(2026, 12, 2)] });
  check('sem WITHIN no servidor, within: true não muda nada (SINCE/BEFORE do dia)', render(compile(b({ filters: { since: '2026-11-10', before: '2026-12-02' } }).query)) === 'SINCE 10-Nov-2026 BEFORE 02-Dec-2026', render(compile(b({ filters: { since: '2026-11-10', before: '2026-12-02' } }).query)));
  const iso = (t) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const tomorrow = iso(Date.now() + 24 * 3600 * 1000);
  built = b({ filters: { before: tomorrow }, within: true });
  check('WITHIN: "até amanhã" (meia-noite local ainda não chegou) sai da consulta (tudo é anterior)', !built.query.before && render(compile(built.query, ['WITHIN'])) === 'ALL', render(compile(built.query, ['WITHIN'])));
  built = b({ filters: { since: tomorrow }, within: true });
  const [ty, tm, td] = tomorrow.split('-').map(Number);
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][tm - 1];
  check('WITHIN: "desde amanhã" fica SINCE com o dia escolhido (instante futuro, nos dois lados de Greenwich)', render(compile(built.query, ['WITHIN'])) === `SINCE ${String(td).padStart(2, '0')}-${mon}-${ty}`, render(compile(built.query, ['WITHIN'])));
  const tokyo = criteria.dayStart('2026-12-09', { within: true, now: Date.UTC(2026, 11, 8, 12) });
  check('dayStart: sem WITHIN = meia-noite UTC; com WITHIN e o dia já começado = meia-noite local', criteria.dayStart('2026-11-10').getTime() === Date.UTC(2026, 10, 10) && criteria.dayStart('2026-11-10', { within: true }).getTime() === new Date(2026, 10, 10).getTime() && tokyo.getTime() >= Date.UTC(2026, 11, 9), { tokyo: tokyo && tokyo.toISOString() });
  built = b({ filters: { attachments: true } });
  check('com anexo fora do Gmail: OU de multipart/ e application/ no Content-Type do topo, conferência depois', built.attachmentsCheck === true && render(compile(built.query)) === 'OR HEADER CONTENT-TYPE multipart/ HEADER CONTENT-TYPE application/' && JSON.stringify(runChecked(built, MSGS)) === '[2,6]', { wire: render(compile(built.query)), candidatas: run(built, MSGS) });
  // Anexo fora de um multipart/mixed no topo: PDF sozinho (application/pdf), Apple Mail (multipart/related ou
  // alternative com o anexo dentro); texto puro e HTML sem anexo saem na conferência
  const ATTACH = [
    { uid: 1, headers: { 'content-type': 'application/pdf; name="nota.pdf"' }, attachment: true },
    { uid: 2, headers: { 'content-type': 'multipart/alternative; boundary=a' } },
    { uid: 3, headers: { 'content-type': 'multipart/related; boundary=b' }, attachment: true },
    { uid: 4, headers: { 'content-type': 'text/plain; charset=utf-8' } },
    { uid: 5, headers: { 'content-type': 'Multipart/Mixed; boundary=c' }, attachment: true },
    { uid: 6, headers: { 'content-type': 'text/html' } },
    { uid: 7, headers: { 'content-type': 'application/octet-stream' }, attachment: true },
  ];
  check('com anexo: PDF sozinho, multipart/related e octet-stream entram; texto e HTML não', JSON.stringify(run(built, ATTACH)) === '[1,2,3,5,7]' && JSON.stringify(runChecked(built, ATTACH)) === '[1,3,5,7]', { candidatas: run(built, ATTACH), conferidas: runChecked(built, ATTACH) });
  built = b({ query: 'nota', filters: { attachments: true, contact: 'ana@palette.test' } });
  const both = render(compile(built.query));
  check('com anexo + texto + contato: o OU dos anexos vai num NOT NOT (o imapflow só aceita um OU por nível)', /NOT NOT OR HEADER CONTENT-TYPE multipart\/ HEADER CONTENT-TYPE application\/$/.test(both) && built.attachmentsCheck === true, both);
  const textAttach = [
    { uid: 1, subject: 'nota fiscal', from: 'x@y.z', headers: { 'content-type': 'application/pdf' }, attachment: true },
    { uid: 2, subject: 'nota', from: 'x@y.z', headers: { 'content-type': 'text/plain' } },
    { uid: 3, subject: 'outra', from: 'x@y.z', headers: { 'content-type': 'multipart/mixed' }, attachment: true },
  ];
  built = b({ query: 'nota', filters: { attachments: true } });
  check('com anexo + texto = E dos dois (o NOT NOT não vira OU)', JSON.stringify(run(built, textAttach)) === '[1]', { uids: run(built, textAttach), wire: render(compile(built.query)) });
  built = b({ filters: { attachments: true }, gmail: true });
  check('com anexo no Gmail: X-GM-RAW "has:attachment", sem conferência', built.attachmentsCheck === false && render(compile(built.query, ['X-GM-EXT-1'])) === 'X-GM-RAW has:attachment' && JSON.stringify(run(built, MSGS, ['X-GM-EXT-1'])) === '[2,6]', render(compile(built.query, ['X-GM-EXT-1'])));
  let refused = null;
  try {
    compile(b({ filters: { attachments: true }, gmail: true }).query);
  } catch (err) {
    refused = err.code;
  }
  check('X-GM-RAW num servidor sem X-GM-EXT-1: o imapflow recusa antes de mandar', refused === 'MissingServerExtension', refused);
  built = b({ query: 'orçamento', below: 5 });
  check('página seguinte: só abaixo do cursor (UID 1:4)', render(compile(built.query)).includes('UID 1:4') && JSON.stringify(run(built, MSGS)) === '[1,3]', render(compile(built.query)));
  built = b({ filters: { unseen: true }, below: 1 });
  check('cursor 1: sem faixa de UID (quem chama devolve página vazia antes)', !('uid' in built.query));
  built = b({});
  check('sem nada = ALL', render(compile(built.query)) === 'ALL', render(compile(built.query)));
  built = b({ query: 'a"b\\c (d)' });
  const quoted = render(compile(built.query));
  check('texto com aspas, barra e parênteses vai citado (uma string só)', compile(built.query).filter((t) => t === 'SUBJECT').length === 1 && compile(built.query).includes('a"b\\c (d)'), quoted);
}

function threadCase() {
  console.log('== 3. conversa (threadCriteria)');
  check('threadId válido = THREADID (OBJECTID) ou X-GM-THRID (Gmail)', render(compile(criteria.threadCriteria({ threadId: 'T123_x-y' }), ['OBJECTID'])) === 'THREADID T123_x-y' && render(compile(criteria.threadCriteria({ threadId: '1789' }), ['X-GM-EXT-1'])) === 'X-GM-THRID 1789');
  const ids = Array.from({ length: 20 }, (_, i) => `<m${i}@x.test>`);
  const q = criteria.threadCriteria({ threadId: 'com espaço', ids: ['lixo', '<a b@x>', ...ids, ids[3]] });
  const picked = q && q.or.filter((c) => c.header['message-id']).map((c) => c.header['message-id']);
  check('threadId inválido cai nos ids; só ids válidos, sem repetir; a raiz e os 11 mais novos (12)', picked && picked.length === 12 && picked[0] === '<m0@x.test>' && picked[11] === '<m19@x.test>' && picked[1] === '<m9@x.test>', picked);
  check('cada id = Message-ID, In-Reply-To e References', q.or.length === 36 && q.or.filter((c) => c.header['in-reply-to']).length === 12 && q.or.filter((c) => c.header.references).length === 12);
  const min = criteria.threadCriteria({ ids, minimal: true });
  check('minimal = só a raiz e o mais novo', min.or.length === 6 && min.or[0].header['message-id'] === '<m0@x.test>' && min.or[3].header['message-id'] === '<m19@x.test>', min.or.length);
  check('nada válido = null', criteria.threadCriteria({ ids: ['x', '<>', `<${'a'.repeat(251)}>`] }) === null);
  const msgs = [
    { uid: 1, headers: { 'message-id': '<raiz@x>' } },
    { uid: 2, headers: { 'message-id': '<r2@x>', 'in-reply-to': '<raiz@x>', references: '<raiz@x>' } },
    { uid: 3, headers: { 'message-id': '<r3@x>', references: '<raiz@x> <r2@x>' } },
    { uid: 4, headers: { 'message-id': '<outra@x>' } },
  ];
  const wire = criteria.threadCriteria({ ids: ['<raiz@x>'] });
  check('a busca da conversa acha a raiz e as respostas, não a outra', JSON.stringify(msgs.filter((m) => matches(compile(wire), m)).map((m) => m.uid)) === '[1,2,3]', render(compile(wire)));
}

function summaryCase() {
  console.log('== 4. resumo: conversa e etiquetas (parse.js)');
  const subj = (s) => P.subjectInfo(s);
  const cases = [
    ['Re: Orçamento', 'orçamento', true],
    ['RES: res: Fwd: ENC: Orçamento  da   obra', 'orçamento da obra', true],
    ['Fwd: Orçamento', 'orçamento', false],
    ['TR : Rapport', 'rapport', false],
    ['AW: WG: Angebot', 'angebot', true],
    ['Re[3]: Pauta', 'pauta', true],
    ['Ｒｅ：Ｔｅｓｔｅ', 'teste', true],
    ['Reunião: pauta', 'reunião: pauta', false],
    ['Re:​ Oi', 'oi', true],
    ['', '', false],
  ];
  const wrongSubj = cases.filter(([s, key, reply]) => subj(s).key !== key || subj(s).reply !== reply).map(([s]) => [s, subj(s)]);
  check(`${cases.length} assuntos: prefixos de resposta/encaminhamento tirados, NFKC, sem invisíveis`, !wrongSubj.length, wrongSubj);
  check('assunto enorme: chave até 200', subj(`Re: ${'x'.repeat(500)}`).key.length === 200);
  const hostile = new Set(['\\Seen', '$Forwarded', 'PALETTE_Trabalho', 'palette_trabalho', 'palette_a b', 'palette_', `palette_${'x'.repeat(41)}`, 'palette_ok)', ...Array.from({ length: 20 }, (_, i) => `palette_e${i}`)]);
  const kws = P.keywordsOf(hostile);
  check('flags hostis: no máximo 12 etiquetas, minúsculas, sem repetir, só as válidas', kws.length === 12 && kws[0] === 'palette_trabalho' && kws.every((k) => criteria.KEYWORD_RE.test(k)) && new Set(kws).size === 12, kws);
  const refs = Array.from({ length: 30 }, (_, i) => `<r${i}@x.test>`);
  const row = {
    uid: 9,
    flags: new Set(['\\Seen', '\\Draft', 'palette_cliente']),
    envelope: { subject: 'Re: Re: Contrato', messageId: '<id9@x.test>', inReplyTo: 'lixo <r29@x.test>', date: new Date('2026-12-01T10:00:00Z') },
    headers: Buffer.from(`References: ${refs.slice(0, 15).join(' ')}\r\n ${refs.slice(15).join('\r\n ')} <com espaço@x>\r\n\r\n`),
    threadId: '1789000000000000001',
  };
  const s = P.summaryFromFetch(row);
  check('resumo: messageId, inReplyTo (1º id válido), draft, keywords, threadId, subjectKey, reply', s.messageId === '<id9@x.test>' && s.inReplyTo === '<r29@x.test>' && s.draft === true && s.seen === true && JSON.stringify(s.keywords) === '["palette_cliente"]' && s.threadId === '1789000000000000001' && s.subjectKey === 'contrato' && s.reply === true, s);
  check('References: a raiz e as 9 mais novas, só ids válidos', s.references.length === 10 && s.references[0] === '<r0@x.test>' && s.references[9] === '<r29@x.test>' && s.references[1] === '<r21@x.test>', s.references);
  const bare = P.summaryFromFetch({ uid: 1, envelope: { subject: 'Oi', messageId: 'sem-colchetes', inReplyTo: null }, threadId: 'com espaço' });
  check('sem cabeçalhos: null/[] (nunca lixo)', bare.messageId === null && bare.inReplyTo === null && JSON.stringify(bare.references) === '[]' && bare.threadId === null && bare.draft === false && JSON.stringify(bare.keywords) === '[]' && bare.reply === false, bare);
  // Trecho de uma parte HTML cortada (BODY[parte]<0.N>): o <head>/<style>/comentário que o corte deixou aberto nunca vira
  // texto (Outlook e newsletters põem KBs de CSS antes do <body>)
  const html = '<html><head><meta charset="utf-8"><title>Título da página</title><style><!--\n' + Array.from({ length: 40 }, (_, i) => `@font-face {font-family:"Fonte ${i}"; panose-1:2 4 5 3;}`).join('\n') + '\n--></style></head><body><p>Oi Ana, segue o contrato revisado.</p><!-- rastreio --><style>p{color:red}</style><p>Abraço</p></body></html>';
  const src = { part: '1', html: true, encoding: '7bit', charset: 'utf-8' };
  const snip = (n) => P.snippetFromPart(Buffer.from(html).subarray(0, n), src);
  const at = (needle, plus) => Buffer.byteLength(html.slice(0, html.indexOf(needle))) + plus;
  const cuts = [600, 1500, at('<body', 30), at('<!-- rastreio', 6), at('<style>p{', 10), Buffer.byteLength(html) - 3];
  const got = cuts.map(snip);
  check('trecho HTML cortado: nem CSS, nem título, nem comentário aberto viram texto', got.every((t) => !/font-face|panose|Título|color|rastreio|-->/.test(t)) && got[0] === '' && got[2].startsWith('Oi Ana') && got[5] === 'Oi Ana, segue o contrato revisado. Abraço', got);
}

// Combinações que a tela de 1.6.0 monta (barra de filtros + texto): o E de tudo num SEARCH só
function screenCase() {
  console.log('== 5. combinações da barra de filtros (1.6.0)');
  const b = (o) => criteria.buildSearch(o);
  const ok = (v) => criteria.normalizeFilters(v, { isAddress: isValidAddress });
  let built = b({ query: 'orçamento', filters: { unseen: true, flagged: true, keyword: 'palette_trabalho', contact: 'carla@exemplo.com', since: '2026-11-01', before: '2026-12-02' } });
  check('texto + não lidas + estrela + etiqueta + contato + período = o E de todos', JSON.stringify(run(built, MSGS)) === '[3]' && ['keyword', 'text', 'contact'].every((k) => built.kinds.includes(k)), { uids: run(built, MSGS), wire: render(compile(built.query)) });
  built = b({ query: 'orçamento', filters: { unseen: true, flagged: true, attachments: true, keyword: 'palette_trabalho', contact: 'carla@exemplo.com', since: '2026-11-01', before: '2026-12-02' } });
  check('os sete filtros e o texto: nada (a 3 não tem anexo); kinds diz anexo, etiqueta, texto e contato', JSON.stringify(runChecked(built, MSGS)) === '[]' && built.attachmentsCheck === true && ['attachments', 'keyword', 'text', 'contact'].every((k) => built.kinds.includes(k)), { uids: run(built, MSGS), kinds: built.kinds });
  built = b({ filters: { contact: 'bruno@palette.test', unseen: true } });
  check('contato + não lidas sem texto: UNSEEN E (remetente OU destinatário OU cópia)', JSON.stringify(run(built, MSGS)) === '[2,5]' && /^UNSEEN OR /.test(render(compile(built.query))), render(compile(built.query)));
  built = b({ filters: { keyword: 'palette_trabalho' } });
  check('só etiqueta (painel ou chip) = KEYWORD', render(compile(built.query)) === 'KEYWORD palette_trabalho' && JSON.stringify(run(built, MSGS)) === '[3,4]', render(compile(built.query)));
  // "Até 01/12" na tela vai como before do dia seguinte: o próprio dia 1º entra
  built = b({ filters: { since: '2026-12-01', before: '2026-12-02' } });
  check('"De 01/12 até 01/12" (before = dia seguinte) acha a mensagem do dia', JSON.stringify(run(built, MSGS)) === '[4]', run(built, MSGS));
  built = b({ filters: { since: '2026-11-25' } });
  check('"Últimos N dias" = só SINCE', render(compile(built.query)) === 'SINCE 25-Nov-2026' && JSON.stringify(run(built, MSGS)) === '[4,5,6]', render(compile(built.query)));
  const filtersOnly = ok({ unseen: true });
  const tagOnly = ok({ keyword: 'palette_t0a1b2c' });
  check('filtro sem texto é válido (a busca da tela vai com texto vazio); palavra-chave palette_t+6 passa', !filtersOnly.error && !tagOnly.error && criteria.cleanQuery('') === '', { filtersOnly, tagOnly });
}

function resultCase() {
  console.log('== 6. conferência do resultado (resultCheck): o SEARCH do contato é "contém"');
  const env = (o) => ({ flags: new Set(o.flags || []), envelope: { from: (o.from || []).map((a) => ({ address: a })), to: (o.to || []).map((a) => ({ address: a })), cc: (o.cc || []).map((a) => ({ address: a })), bcc: (o.bcc || []).map((a) => ({ address: a })) } });
  check('sem filtro de contato nem marcas: sem conferência', criteria.resultCheck({}) === null && criteria.resultCheck({ attachments: true, since: '2026-11-01' }) === null);
  const ana = criteria.resultCheck({ contact: 'ana@empresa.com' });
  const rows = {
    remetente: env({ from: ['Ana@Empresa.com'] }),
    cópia: env({ cc: ['ana@empresa.com'] }),
    'cópia oculta': env({ bcc: ['ana@empresa.com'] }),
    'joana@empresa.com': env({ from: ['joana@empresa.com'] }),
    'ana@empresa.com.br': env({ to: ['ana@empresa.com.br'] }),
    'ana@empresa.combo.net': env({ from: ['ana@empresa.combo.net'] }),
    'sem envelope': { flags: new Set() },
  };
  const passed = Object.entries(rows).filter(([, r]) => ana(r)).map(([k]) => k);
  check('contato: só o endereço exato (sem diferença de maiúsculas), em qualquer campo', JSON.stringify(passed) === JSON.stringify(['remetente', 'cópia', 'cópia oculta']), passed);
  const marks = criteria.resultCheck({ unseen: true, flagged: true, keyword: 'palette_trabalho' });
  check('marcas: lida, sem estrela ou sem a etiqueta saem (mudou entre o SEARCH e o FETCH)', marks(env({ flags: ['\\Flagged', 'palette_trabalho'] })) && !marks(env({ flags: ['\\Seen', '\\Flagged', 'palette_trabalho'] })) && !marks(env({ flags: ['palette_trabalho'] })) && !marks(env({ flags: ['\\Flagged'] })) && marks(env({ flags: ['\\flagged', 'Palette_Trabalho'] })));
}

const T0 = Date.now();
filtersCase();
searchCase();
threadCase();
summaryCase();
screenCase();
if (typeof criteria.resultCheck === 'function') resultCase();
else console.log('== 6. sem resultCheck nesta versão (pulado)');
console.log(`\n${failures.length ? 'FALHOU' : 'OK'}: ${failures.length} falha(s) em ${((Date.now() - T0) / 1000).toFixed(1)} s`);
if (failures.length) {
  for (const f of failures) console.log(`  - ${f}`);
  process.exitCode = 1;
}
