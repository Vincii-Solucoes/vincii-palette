'use strict';
// Agrupamento das conversas da lista (src/renderer/mail/threads.js, o arquivo da tela) num vm, sem DOM nem servidor:
// id de conversa do Gmail (X-GM-THRID) e do RFC 8474, References/In-Reply-To (também quebrados e em ciclo), irmãs que
// citam um e-mail que não está na pasta (Outlook), o mesmo assunto em conversas diferentes, References forjado, a regra
// só pelo assunto (genérico, endereço em comum fora o da conta, 30 dias, quem respondeu entre De/Para/Cc da outra e
// vice-versa: um e-mail de fora com o endereço verdadeiro em Cc não entra), sem assunto ("" ou "Re:": só a resposta
// direta, In-Reply-To, de quem participa), sem Message-ID, rascunho, ordem e chave (UID mais nova, estável quando a
// página seguinte junta mais antigas) e limites (ids ruins, listas grandes; mil irmãs = uma conversa só). No fim, o
// preço registrado da regra dos dois sentidos (véspera da publicação): sem cabeçalhos, a resposta só para mim de quem
// estava em Cc, o outro endereço da mesma pessoa e a lista de discussão NÃO juntam (esperado); com In-Reply-To ou com o
// id do Gmail, juntam.
//   node scripts/mail-test/threads-test.js
//   ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron scripts/mail-test/threads-test.js
// Imprime PASS/FAIL por conferência; código de saída ≠ 0 se alguma falhar. Leva menos de 1 s.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(process.env.MAIL_SCREEN_ROOT || path.join(__dirname, '..', '..'));
const code = fs.readFileSync(path.join(ROOT, 'src/renderer/mail/threads.js'), 'utf8');
const T = vm.runInNewContext(`${code}\n;MailThreads`, {}, { filename: 'threads.js' });

const failures = [];
function check(name, ok, detail) {
  const text = detail === undefined ? '' : ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`.slice(0, 400);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${text}`);
  if (!ok) failures.push(name);
  return !!ok;
}

const ME = 'eu@exemplo.test';
const D0 = Date.UTC(2026, 10, 1, 12);
const addr = (a) => ({ name: a.split('@')[0], address: a });
/** Resumo como o do motor: uid, assunto (subjectKey/reply como o parse.js), ids, endereços e data. */
function msg(uid, o = {}) {
  const subject = o.subject ?? `Assunto ${uid}`;
  const m = /^((?:\s*(?:re|res|resp|aw|sv|enc|fwd?|tr)\s*:\s*)+)/i.exec(subject);
  const key = (m ? subject.slice(m[0].length) : subject).trim().toLowerCase();
  return {
    uid,
    subject,
    subjectKey: key,
    reply: !!(m && /\b(re|res|resp|aw|sv)\b/i.test(m[1])),
    messageId: 'id' in o ? o.id : `<m${uid}@exemplo.test>`,
    inReplyTo: o.irt || null,
    references: o.refs || [],
    threadId: o.thrid || null,
    from: addr(o.from || 'ana@exemplo.test'),
    to: (o.to || [ME]).map(addr),
    cc: (o.cc || []).map(addr),
    date: new Date(D0 + (o.day ?? uid) * 86400000).toISOString(),
    draft: !!o.draft,
    seen: true,
  };
}
// A lista vem da mais nova para a mais antiga
const screen = (list) => list.slice().sort((a, b) => b.uid - a.uid);
const groups = (list, opts = { self: [ME] }) => T.group(screen(list), opts).map((g) => g.members.map((m) => m.uid).sort((a, b) => a - b));
const shape = (gs) => JSON.stringify(gs.map((g) => g.join(',')).sort());
const id = (uid) => `<m${uid}@exemplo.test>`;

function basics() {
  const chain = [msg(1, { subject: 'Reunião de quinta' }), msg(2, { subject: 'Re: Reunião de quinta', irt: id(1), refs: [id(1)] }), msg(3, { subject: 'RE: Reunião de quinta', irt: id(2), refs: [id(1), id(2)] })];
  check('cadeia por In-Reply-To/References', shape(groups(chain)) === shape([[1, 2, 3]]), groups(chain));
  const onlyIrt = [msg(1, { subject: 'Proposta comercial' }), msg(4, { subject: 'Re: Proposta comercial', irt: id(1) })];
  check('só In-Reply-To (Outlook)', shape(groups(onlyIrt)) === shape([[1, 4]]), groups(onlyIrt));
  const siblings = [msg(5, { subject: 'Re: Viagem', irt: '<fora@exemplo.test>' }), msg(6, { subject: 'Re: Viagem', irt: '<fora@exemplo.test>' })];
  check('irmãs que citam um e-mail fora da pasta', shape(groups(siblings)) === shape([[5, 6]]), groups(siblings));
  const forged = [msg(1, { subject: 'Seu extrato do banco' }), msg(7, { subject: 'Re: oi', irt: id(1), refs: [id(1)] })];
  check('References forjado com outro assunto não junta', shape(groups(forged)) === shape([[1], [7]]), groups(forged));
  const emptySide = [msg(1, { subject: '' }), msg(8, { subject: 'Re: Planilha', irt: id(1) })];
  check('assunto vazio de um lado junta', shape(groups(emptySide)) === shape([[1, 8]]), groups(emptySide));
  // Mesmo assunto, conversas diferentes (sem cabeçalho que ligue e sem ser resposta)
  const sameSubject = [msg(1, { subject: 'Re: oi', from: 'ana@exemplo.test' }), msg(2, { subject: 'Re: oi', from: 'ana@exemplo.test' }), msg(3, { subject: 'Relatório mensal', from: 'ana@exemplo.test' }), msg(4, { subject: 'Relatório mensal', from: 'bruno@exemplo.test' })];
  check('mesmo assunto em conversas diferentes não junta ("Re: oi", sem resposta)', shape(groups(sameSubject)) === shape([[1], [2], [3], [4]]), groups(sameSubject));
  // Assunto trocado no meio da conversa: separa (regra do Gmail)
  const changed = [msg(1, { subject: 'Orçamento da obra' }), msg(2, { subject: 'Re: Orçamento da obra', irt: id(1), refs: [id(1)] }), msg(3, { subject: 'Novo assunto aqui', irt: id(2), refs: [id(1), id(2)] })];
  check('assunto trocado no meio separa', shape(groups(changed)) === shape([[1, 2], [3]]), groups(changed));
  // Grupo com um assunto não aceita outro por um elo sem assunto (sem transitividade pelo vazio)
  const bridge = [msg(1, { subject: '' }), msg(2, { subject: 'Re: Alfa beta', irt: id(1) }), msg(3, { subject: 'Re: Gama delta', irt: id(1) })];
  const b = groups(bridge);
  check('elo sem assunto não junta dois assuntos', b.length === 2 && b.some((g) => g.includes(2)) && !b.some((g) => g.includes(2) && g.includes(3)), b);
  // Assunto vazio (ou só "Re:") só entra pela resposta direta de quem estava na mensagem (ou da própria conta)
  const root = msg(1, { subject: 'Contrato de locação', from: 'ana@exemplo.test' });
  const strangerRe = [root, msg(7, { subject: 'Re:', irt: id(1), refs: [id(1)], from: 'golpe@fora.test' })];
  check('"Re:" vazio de quem não estava na conversa não junta', shape(groups(strangerRe)) === shape([[1], [7]]), groups(strangerRe));
  const refsOnly = [root, msg(8, { subject: '', refs: [id(1)], from: 'ana@exemplo.test' })];
  check('assunto vazio só por References (sem In-Reply-To) não junta', shape(groups(refsOnly)) === shape([[1], [8]]), groups(refsOnly));
  const peerReply = [root, msg(9, { subject: '', irt: id(1), from: 'ana@exemplo.test' })];
  check('assunto vazio, resposta direta de quem estava: junta', shape(groups(peerReply)) === shape([[1, 9]]), groups(peerReply));
  const myReply = [root, msg(10, { subject: 'Re:', irt: id(1), from: ME, to: ['ana@exemplo.test'] })];
  check('assunto vazio, resposta direta da própria conta: junta', shape(groups(myReply)) === shape([[1, 10]]), groups(myReply));
  const ccReply = [msg(1, { subject: 'Contrato de locação', cc: ['bruno@exemplo.test'] }), msg(11, { subject: '', irt: id(1), from: 'bruno@exemplo.test' })];
  check('assunto vazio, resposta direta de quem estava em cópia: junta', shape(groups(ccReply)) === shape([[1, 11]]), groups(ccReply));
}

function serverIds() {
  // Gmail: X-GM-THRID manda (junta mesmo com assunto trocado; ids diferentes não juntam por cabeçalho)
  const gmail = [msg(1, { subject: 'Entrega', thrid: '1785000000000000001' }), msg(2, { subject: 'Outra coisa', thrid: '1785000000000000001' }), msg(3, { subject: 'Re: Entrega', irt: id(1), thrid: '1785000000000000002' })];
  check('X-GM-THRID junta e separa', shape(groups(gmail)) === shape([[1, 2], [3]]), groups(gmail));
  const mixed = [msg(1, { subject: 'Entrega', thrid: 'T1' }), msg(2, { subject: 'Re: Entrega', irt: id(1) })];
  check('sem id de um lado: cabeçalho junta', shape(groups(mixed)) === shape([[1, 2]]), groups(mixed));
  const badThread = [msg(1, { subject: 'A conta', thrid: 'x y' }), msg(2, { subject: 'B conta', thrid: 'x y' })];
  check('id de conversa inválido é ignorado', shape(groups(badThread)) === shape([[1], [2]]), groups(badThread));
}

function broken() {
  const cycle = [msg(1, { subject: 'Ciclo', irt: id(2), refs: [id(3)] }), msg(2, { subject: 'Re: Ciclo', irt: id(3), refs: [id(1)] }), msg(3, { subject: 'Re: Ciclo', irt: id(1), refs: [id(2)] })];
  check('ciclo de References', shape(groups(cycle)) === shape([[1, 2, 3]]), groups(cycle));
  const self = [msg(1, { subject: 'Eu mesmo', irt: id(1), refs: [id(1), id(1)] })];
  check('mensagem que cita a si mesma', shape(groups(self)) === shape([[1]]), groups(self));
  const bad = [msg(1, { subject: 'Ids ruins' }), msg(2, { subject: 'Re: Ids ruins', irt: '<a b@x>', refs: ['"<m1@exemplo.test>"', 'm1@exemplo.test', 42, null, `<${'x'.repeat(300)}@x>`] })];
  check('ids ruins não ligam nada', shape(groups(bad)) === shape([[1], [2]]), groups(bad));
  const noId = [msg(1, { subject: 'Sem id', id: null }), msg(2, { subject: 'Sem id', id: null }), msg(3, { subject: 'Re: Sem id', id: null, irt: id(9) }), msg(4, { subject: 'Re: Sem id', id: null, irt: id(9) })];
  check('sem Message-ID: só ligam pelo que citam', shape(groups(noId)) === shape([[1], [2], [3, 4]]), groups(noId));
  const dupe = [msg(1, { subject: 'Cópia', id: '<igual@x.test>' }), msg(2, { subject: 'Cópia', id: '<igual@x.test>' })];
  check('a mesma mensagem duas vezes na pasta junta', shape(groups(dupe)) === shape([[1, 2]]), groups(dupe));
  const reuse = [msg(1, { subject: 'Boleto vencendo', id: '<igual@x.test>' }), msg(2, { subject: 'Promoção imperdível', id: '<igual@x.test>' }), msg(3, { subject: 'Re: Promoção imperdível', irt: '<igual@x.test>' })];
  check('Message-ID repetido com outro assunto não junta', shape(groups(reuse)) === shape([[1], [2, 3]]), groups(reuse));
  const holes = T.group([null, 1, { uid: 'x' }, { uid: 5 }, { uid: 6, references: 'nada', inReplyTo: 7, subjectKey: 9 }], {});
  check('entradas estranhas não quebram', holes.length === 2, holes.map((g) => g.key));
  check('sem lista', T.group(undefined).length === 0 && T.group([], {}).length === 0);
}

function fallback() {
  const base = { subject: 'Reunião de quinta', from: 'ana@exemplo.test', to: [ME] };
  const pair = [msg(1, base), msg(2, { ...base, subject: 'Re: Reunião de quinta', day: 3 })];
  check('só pelo assunto: resposta, endereço em comum, 3 dias', shape(groups(pair)) === shape([[1, 2]]), groups(pair));
  const onlyMe = [msg(1, { ...base, from: 'carla@exemplo.test' }), msg(2, { ...base, subject: 'Re: Reunião de quinta', from: 'davi@exemplo.test' })];
  check('só pelo assunto: o endereço da conta não conta', shape(groups(onlyMe)) === shape([[1], [2]]), groups(onlyMe));
  // Sem self o próprio endereço é um endereço em comum, mas quem respondeu (davi) não estava na mensagem da carla
  check('só pelo assunto: sem self, quem respondeu tem de estar na outra', shape(groups(onlyMe, {})) === shape([[1], [2]]), groups(onlyMe, {}));
  const withCc = [msg(1, { ...base, from: 'carla@exemplo.test', to: [ME, 'davi@exemplo.test'] }), msg(2, { ...base, subject: 'Re: Reunião de quinta', from: 'davi@exemplo.test', to: [ME, 'carla@exemplo.test'], day: 2 })];
  check('só pelo assunto: resposta de quem estava em Para/Cc, para quem mandou, junta', shape(groups(withCc)) === shape([[1, 2]]), groups(withCc));
  const mine = [msg(1, base), msg(2, { ...base, subject: 'Re: Reunião de quinta', from: ME, to: ['ana@exemplo.test'], day: 2 })];
  check('só pelo assunto: a minha resposta sem cabeçalhos junta', shape(groups(mine)) === shape([[1, 2]]), groups(mine));
  // Golpe: remetente parecido, sem In-Reply-To/References, o endereço verdadeiro em Cc (revisão de segurança da 1.6.0)
  const real = { subject: 'Contrato de locação sala 12', from: 'contas@fornecedor.test', to: [ME] };
  const hijack = [
    msg(10, real),
    msg(11, { ...real, subject: 'Re: Contrato de locação sala 12', from: ME, to: ['contas@fornecedor.test'], irt: id(10), refs: [id(10)], day: 10 }),
    msg(12, { ...real, subject: 'RE: Contrato de locação sala 12', from: 'contas@fornecedor-pagamentos.test', to: [ME], cc: ['contas@fornecedor.test'], day: 11 }),
  ];
  check('só pelo assunto: e-mail de fora com o endereço verdadeiro em Cc não entra na conversa', shape(groups(hijack)) === shape([[10, 11], [12]]), groups(hijack));
  const hijack2 = [msg(10, real), msg(11, { ...real, subject: 'Re: Contrato de locação sala 12', day: 10 }), msg(12, { ...real, subject: 'RE: Contrato de locação sala 12', from: 'contas@fornecedor-pagamentos.test', to: [ME], cc: ['contas@fornecedor.test'], day: 11 })];
  check('só pelo assunto: nem quando a resposta verdadeira também vem sem cabeçalhos', shape(groups(hijack2)) === shape([[10, 11], [12]]), groups(hijack2));
  const late = [msg(1, base), msg(2, { ...base, subject: 'Re: Reunião de quinta', day: 40 })];
  check('só pelo assunto: mais de 30 dias não junta', shape(groups(late)) === shape([[1], [2]]), groups(late));
  const noReply = [msg(1, base), msg(2, { ...base, day: 2 })];
  check('só pelo assunto: sem "Re:" não junta', shape(groups(noReply)) === shape([[1], [2]]), groups(noReply));
  const fwd = [msg(1, base), msg(2, { ...base, subject: 'Enc: Reunião de quinta', day: 2 })];
  check('só pelo assunto: encaminhada não junta', shape(groups(fwd)) === shape([[1], [2]]), groups(fwd));
  for (const s of ['Teste', 'Oi', '(sem assunto)', 'Obrigado', 'Reunião', 'abc', '12345 678']) {
    const g = [msg(1, { ...base, subject: s }), msg(2, { ...base, subject: `Re: ${s}`, day: 2 })];
    check(`só pelo assunto: genérico "${s}" não junta`, shape(groups(g)) === shape([[1], [2]]), groups(g));
  }
  const withRefs = [msg(1, base), msg(2, { ...base, subject: 'Re: Reunião de quinta', irt: '<outra@x.test>', day: 2 })];
  check('só pelo assunto: com In-Reply-To (de outra) não usa o assunto', shape(groups(withRefs)) === shape([[1], [2]]), groups(withRefs));
  check('generic()', T.generic('teste') && T.generic('oi') && T.generic('(sem assunto)') && T.generic('1234567') && !T.generic('reunião de quinta'));
  const draft = [msg(1, base), msg(2, { ...base, subject: 'Re: Reunião de quinta', irt: id(1), draft: true })];
  check('rascunho fica sozinho', shape(groups(draft)) === shape([[1], [2]]), groups(draft));
}

function order() {
  const list = [msg(1, { subject: 'Alfa projeto' }), msg(2, { subject: 'Beta projeto' }), msg(3, { subject: 'Re: Alfa projeto', irt: id(1) }), msg(4, { subject: 'Gama projeto' }), msg(5, { subject: 'Re: Beta projeto', irt: id(2) })];
  const g = T.group(screen(list), { self: [ME] });
  check('ordem da tela pela mais nova de cada conversa', JSON.stringify(g.map((c) => c.key)) === '[5,4,3]', g.map((c) => c.key));
  check('membros na ordem da tela', JSON.stringify(g[0].members.map((m) => m.uid)) === '[5,2]', g[0].members.map((m) => m.uid));
  // Página seguinte (mais antigas) junta na conversa que já estava na tela: a chave não muda
  const page1 = [msg(10, { subject: 'Re: Longa', irt: id(9) }), msg(9, { subject: 'Re: Longa', irt: id(8) })];
  const page2 = [msg(8, { subject: 'Re: Longa', irt: id(7) }), msg(7, { subject: 'Longa' })];
  const k1 = T.group(page1, {}).map((c) => c.key);
  const k2 = T.group([...page1, ...page2], {});
  check('conversa que atravessa páginas: uma linha, mesma chave', JSON.stringify(k1) === '[10]' && k2.length === 1 && k2[0].key === 10 && k2[0].members.length === 4, { k1, k2: k2.map((c) => [c.key, c.members.length]) });
}

function limits() {
  // 3000 mensagens, 300 conversas de 10, mais 400 com o mesmo assunto não genérico (só pelo assunto) — rápido
  const list = [];
  let uid = 1;
  for (let c = 0; c < 300; c++) {
    const root = uid;
    for (let k = 0; k < 10; k++, uid++) list.push(msg(uid, { subject: k ? `Re: Conversa ${c}` : `Conversa ${c}`, irt: k ? id(uid - 1) : null, refs: k ? [id(root), id(uid - 1)] : [], day: c }));
  }
  for (let k = 0; k < 400; k++, uid++) list.push(msg(uid, { subject: 'Re: Relatório diário', from: `p${k % 7}@exemplo.test`, day: k % 25 }));
  const t0 = Date.now();
  const g = T.group(screen(list), { self: [ME] });
  const ms = Date.now() - t0;
  check('3400 mensagens em menos de 500 ms', ms < 500, { ms, groups: g.length });
  check('300 conversas de 10', g.filter((c) => c.members.length === 10).length === 300, g.filter((c) => c.members.length === 10).length);
  // Mil irmãs citando o mesmo e-mail: uma conversa, sem custo quadrático
  const many = Array.from({ length: 1000 }, (_, i) => msg(i + 1, { subject: 'Re: Mutirão', irt: '<raiz@x.test>' }));
  const t1 = Date.now();
  const gm = T.group(many, {});
  check('mil irmãs viram uma conversa rápido', gm.length === 1 && Date.now() - t1 < 500, { groups: gm.length, ms: Date.now() - t1 });
}

// O preço da regra "cada uma conhece a outra" (só pelo assunto): respostas de verdade, sem cabeçalhos, que ficam em
// linhas separadas — registrado para a troca não mudar calada. Com In-Reply-To ou id do servidor, juntam.
function fallbackCost() {
  const S = 'Contrato de locação sala 12';
  const ccOnlyMe = [msg(1, { subject: S, from: 'ana@x.test', to: [ME], cc: ['carlos@x.test'] }), msg(2, { subject: `RE: ${S}`, from: 'carlos@x.test', to: [ME], day: 2 })];
  check('não junta (esperado): quem estava em Cc responde só para mim, sem cabeçalhos', shape(groups(ccOnlyMe)) === shape([[1], [2]]), groups(ccOnlyMe));
  const alias = [msg(1, { subject: S, from: 'ana@x.test', to: [ME], cc: ['bruno@x.test'] }), msg(2, { subject: `RE: ${S}`, from: 'ana.souza@x.test', to: [ME], cc: ['bruno@x.test'], day: 2 })];
  check('não junta (esperado): a mesma pessoa responde por outro endereço, sem cabeçalhos', shape(groups(alias)) === shape([[1], [2]]), groups(alias));
  const list = [msg(1, { subject: S, from: 'alice@x.test', to: ['lista@listas.test'] }), msg(2, { subject: `Re: ${S}`, from: 'bob@y.test', to: ['lista@listas.test'], day: 2 })];
  check('não junta (esperado): resposta numa lista de discussão, sem cabeçalhos', shape(groups(list)) === shape([[1], [2]]), groups(list));
  const chain = [...ccOnlyMe, msg(3, { subject: `RE: ${S}`, from: 'ana@x.test', to: [ME], cc: ['carlos@x.test'], day: 3 })];
  check('cadeia "Cc respondeu só para mim" + nova da ana: duas linhas (esperado)', shape(groups(chain)) === shape([[1, 3], [2]]), groups(chain));
  const listIrt = [msg(1, { subject: S, from: 'alice@x.test', to: ['lista@listas.test'] }), msg(2, { subject: `Re: ${S}`, from: 'bob@y.test', to: ['lista@listas.test'], irt: id(1), refs: [id(1)], day: 2 })];
  const ccThr = [msg(1, { subject: S, from: 'ana@x.test', to: [ME], cc: ['carlos@x.test'], thrid: '177' }), msg(2, { subject: `RE: ${S}`, from: 'carlos@x.test', to: [ME], thrid: '177', day: 2 })];
  const ccAll = [msg(1, { subject: S, from: 'ana@x.test', to: [ME], cc: ['carlos@x.test'] }), msg(2, { subject: `RE: ${S}`, from: 'carlos@x.test', to: ['ana@x.test'], cc: [ME], day: 2 })];
  check('juntam: lista com In-Reply-To, Cc só para mim com o id do Gmail, Cc respondendo a todos sem cabeçalhos', shape(groups(listIrt)) === shape([[1, 2]]) && shape(groups(ccThr)) === shape([[1, 2]]) && shape(groups(ccAll)) === shape([[1, 2]]), { listIrt: groups(listIrt), ccThr: groups(ccThr), ccAll: groups(ccAll) });
}

const T0 = Date.now();
basics();
serverIds();
broken();
fallback();
order();
limits();
fallbackCost();
console.log(`\n${failures.length ? 'FALHOU' : 'OK'}: ${failures.length} falha(s) em ${((Date.now() - T0) / 1000).toFixed(1)} s`);
if (failures.length) {
  for (const f of failures) console.log(`  - ${f}`);
  process.exitCode = 1;
}
