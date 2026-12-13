'use strict';
// Teste do src/renderer/mail/sanitize.js DE VERDADE (o arquivo da tela, carregado por <script> numa página local de uma
// janela escondida do Electron, com o DOMParser do Chromium): sem motor, sem rede, sem conta. Duas partes:
//  1. Corpus de regressão (casos do AGENTS.md que passaram pelas rodadas de revisão do sanitizador): avisos de link
//     enganoso (domínio do texto × destino, barra de divisão, %2E, i cirílico, acento, usuário na URL, controles C0,
//     NFKC e pontos parecidos, letras circuladas, rótulo colado, palavras que não são endereço), direção do texto
//     (RLO/LRO, <bdo>, marcas dentro do link, ilha LTR data-p-ltr), display:contents, scripts/on*, imagem remota
//     contada, CSP e sandbox, texto puro (linkificador, 。/｡, FF entre endereços, linhas citadas) e texto grande.
//  2. Citação recolhida (1.6.0; pulada numa versão sem ela): Gmail, Apple Mail/Thunderbird (cite), Outlook
//     (#divRplyFwdMsg, com o <hr> de antes; e o da área de trabalho, WordSection1), "De:/Enviado:/Para:/Assunto:",
//     texto puro "Em … escreveu:" + ">"; não recolhe encaminhada (também "Assunto: ENC:/FW:/Fwd:"),
//     citação com texto depois, citação dentro de <a> nem linha de tabela; o link enganoso escondido na citação ainda
//     avisa; o <details> não vem aberto nem com script/on*; citação enorme recolhe rápido; data-p-quote do e-mail sai;
//     o CSS do e-mail não esconde, não escreve no "•••" nem abre o recolhido (renderizado); e-mail montado com 300
//     níveis e 400 mil nós não trava a busca.
//   ./node_modules/.bin/electron scripts/mail-test/sanitize-test.js
//   MAIL_SANITIZE_ROOT=<pasta com src/>       testa outra versão (ex.: a da HEAD exportada com git archive)
//   MAIL_SANITIZE_SNAPSHOT=<arquivo.json>     sem o arquivo, grava a saída do corpus; com ele, compara (a saída do corpus
//                                             tem de ser idêntica entre a versão antiga e a nova)
// Imprime PASS/FAIL por conferência; código de saída ≠ 0 se alguma falhar. Leva poucos segundos.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

const ROOT = path.resolve(process.env.MAIL_SANITIZE_ROOT || path.join(__dirname, '..', '..'));
const FILE = path.join(ROOT, 'src/renderer/mail/sanitize.js');
const PROFILE = fs.mkdtempSync(path.join(os.tmpdir(), 'palette-sanitize-test-'));
app.setPath('userData', PROFILE);
app.setName('PaletteSanitizeTest');

const failures = [];
function check(name, ok, detail) {
  const text = detail === undefined ? '' : ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${text.length > 400 ? `${text.slice(0, 400)}…` : text}`);
  if (!ok) failures.push(name);
}

let win = null;
const js = (code) => win.webContents.executeJavaScript(code);

// Roda o prepare() na página e devolve o que interessa: tipo, html/body, remote, os avisos (url → shown), large e
// collapsed, mais uma leitura do documento limpo (links, data-p-ltr, details) num DOMParser inerte da própria página.
function run(message) {
  return js(`(() => {
    const S = MailSanitize;
    const t0 = performance.now();
    const c = S.prepare(${JSON.stringify(message)});
    const ms = performance.now() - t0;
    const out = c.kind === 'html' ? c.html : c.body;
    const doc = new DOMParser().parseFromString(out, 'text/html');
    const links = Array.from(doc.querySelectorAll('a')).map((a) => ({ href: a.getAttribute('href'), text: a.textContent, ltr: a.hasAttribute('data-p-ltr'), title: a.getAttribute('title'), quoted: !!a.closest('details[data-p-quote]') }));
    const details = Array.from(doc.querySelectorAll('details[data-p-quote]')).map((d) => ({ open: d.hasAttribute('open'), summary: (d.querySelector(':scope > summary') || {}).textContent || null, title: (d.querySelector(':scope > summary') || { getAttribute: () => null }).getAttribute('title'), text: d.textContent.length, attrs: Array.from(d.attributes).map((a) => a.name) }));
    const anyOn = Array.from(doc.querySelectorAll('*')).some((n) => Array.from(n.attributes).some((a) => /^on/i.test(a.name)));
    return {
      kind: c.kind, out, remote: c.remote, large: !!c.large, fallback: !!c.fallback, collapsed: c.collapsed === true,
      deceptive: Array.from(c.deceptive.entries()).map(([k, v]) => [k, v.shown, v.host]),
      links, details, anyOn, scripts: doc.querySelectorAll('script').length, ms,
      visible: doc.body ? doc.body.textContent.replace(/\\s+/g, ' ').trim() : '',
    };
  })()`);
}
// O link clicado (url) cai no aviso de link enganoso desta mensagem?
const warns = (message, url) => js(`(() => { const c = MailSanitize.prepare(${JSON.stringify(message)}); const d = MailSanitize.findDeceptive(c, ${JSON.stringify(url)}); return d ? d.shown : null; })()`);

const html = (body) => ({ html: `<!doctype html><html><body>${body}</body></html>`, text: '' });
const text = (value) => ({ text: value });

// ---------- 1. corpus de regressão ----------
// [nome, mensagem, url clicada, avisa?]
const DECEPTIVE = [
  ['texto mostra outro domínio', html('<a href="https://golpe.exemplo.net/x">https://banco.exemplo.com.br</a>'), 'https://golpe.exemplo.net/x', true],
  ['link honesto (mesmo site)', html('<a href="https://banco.exemplo.com.br/b">https://banco.exemplo.com.br/a</a>'), 'https://banco.exemplo.com.br/b', false],
  ['subdomínio do mesmo site', html('<a href="https://www.itau.com.br/x">itau.com.br</a>'), 'https://www.itau.com.br/x', false],
  ['palavra no meio da frase', html('<a href="https://evil.example/x">Acesse itau.com.br agora</a>'), 'https://evil.example/x', true],
  ['barra de divisão (∕) no texto', html('<a href="https://itau.com.br∕login.evil.com">https://itau.com.br∕login.evil.com</a>'), 'https://itau.com.br∕login.evil.com', true],
  ['%2E no host', html('<a href="https://itau.com.br%2E%65%76%69%6C.com/x">https://itau.com.br%2E%65%76%69%6C.com/x</a>'), 'https://itau.com.br.evil.com/x', true],
  ['i cirílico (іtau.com.br)', html('<a href="https://іtau.com.br/">іtau.com.br</a>'), 'https://іtau.com.br/', true],
  ['acento de verdade (pão.com.br)', html('<a href="https://pão.com.br/">https://pão.com.br/</a>'), 'https://pão.com.br/', true],
  ['usuário na URL', html('<a href="https://www.itau.com.br@evil.example/">clique aqui</a>'), 'https://www.itau.com.br@evil.example/', true],
  ['backspace no meio do texto', html('<a href="https://evil.example/">itau.c&#8;om.br</a>'), 'https://evil.example/', true],
  ['VT depois do endereço', html('<a href="https://evil.example/">itau.com.br&#11;24h</a>'), 'https://evil.example/', true],
  ['largura total (NFKC)', html('<a href="https://evil.example/">ｗｗｗ．ｉｔａｕ．ｃｏｍ．ｂｒ</a>'), 'https://evil.example/', true],
  ['ponto ideográfico (。)', html('<a href="https://evil.example/">itau。com。br</a>'), 'https://evil.example/', true],
  ['ponto de meia largura (｡)', html('<a href="https://evil.example/">itau｡com｡br</a>'), 'https://evil.example/', true],
  ['letras circuladas', html('<a href="https://evil.example/">ⓘⓣⓐⓤ.ⓒⓞⓜ.ⓑⓡ</a>'), 'https://evil.example/', true],
  ['rótulo colado (Site:)', html('<a href="https://evil.example/">Site:itau.com.br</a>'), 'https://evil.example/', true],
  ['seta colada (→)', html('<a href="https://evil.example/">→itau.com.br</a>'), 'https://evil.example/', true],
  ['aspas em volta', html('<a href="https://evil.example/">«itau.com.br»</a>'), 'https://evil.example/', true],
  ['pedaço escondido colado', html('<a href="https://golpe.example.net/">banco.example.com.br<span hidden>.golpe.example.net</span></a>'), 'https://golpe.example.net/', true],
  ['endereço no alt da imagem', html('<a href="https://evil.example/"><img alt="itau.com.br" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="></a>'), 'https://evil.example/', true],
  ['hífen suave no meio', html('<a href="https://evil.example/">ita&shy;u.com.br</a>'), 'https://evil.example/', true],
  ['arquivo não é endereço (foto.perfil_2024.jpg)', html('<a href="https://evil.example/">foto.perfil_2024.jpg</a>'), 'https://evil.example/', false],
  ['arquivo não é endereço (Relatorio.Final(1).pdf)', html('<a href="https://evil.example/">Relatorio.Final(1).pdf</a>'), 'https://evil.example/', false],
  ['e-mail com + não é endereço do link', html('<a href="https://evil.example/">joao.silva+news@gmail.com</a>'), 'https://evil.example/', false],
  ['@perfil não é endereço', html('<a href="https://evil.example/">@perfil</a>'), 'https://evil.example/', false],
  ['mailto nunca avisa', html('<a href="mailto:contato@evil.example">itau.com.br</a>'), 'mailto:contato@evil.example', false],
  ['texto puro: barra de divisão', text('Veja https://itau.com.br∕login.evil.com hoje'), 'https://itau.com.br∕login.evil.com', true],
  ['texto puro: usuário na URL', text('Veja https://www.itau.com.br@evil.example/ hoje'), 'https://www.itau.com.br@evil.example/', true],
  ['texto puro: link honesto', text('Veja https://www.itau.com.br/x hoje'), 'https://www.itau.com.br/x', false],
];

const SNAP = [];
async function corpus() {
  for (const [name, message, url, expected] of DECEPTIVE) {
    const shown = await warns(message, url);
    check(`aviso: ${name}`, !!shown === expected, { shown, expected });
  }
  const notListed = await warns(html('<a href="https://evil.example/">itau.com.br</a>'), 'https://outro.example/');
  check('aviso: só o link da mensagem', notListed === null, notListed);

  // Direção do texto
  const rlo = await run(html('<p>‮olá</p><a href="https://evil.example/rb.moc.uati//:sptth">‮https://evil.example/rb.moc.uati//:sptth</a>'));
  check('RLO dentro do link sai, fora vira RLE', !rlo.out.includes('‮') && rlo.out.includes('‫') && rlo.links[0] && !/[‪-‮]/.test(rlo.links[0].text), rlo.links);
  check('link latino ganha data-p-ltr', rlo.links[0] && rlo.links[0].ltr, rlo.links);
  const lro = await run(html('<p>‭abc</p>'));
  check('LRO vira LRE', !lro.out.includes('‭') && lro.out.includes('‪'));
  const bdo = await run(html('<bdo dir="rtl">moc.live</bdo>'));
  check('<bdo> vira <span> sem dir', !/<bdo/i.test(bdo.out) && /<span>moc\.live<\/span>/.test(bdo.out), bdo.out.slice(-80));
  const pieces = await run(html('<a href="https://evil.example/x"><span dir="rtl">.br/login</span><bdi>.com</bdi>‏https://itau</a>'));
  check('marcas de direção dentro do link saem', pieces.links[0] && !/[‎‏؜⁦-⁩]/.test(pieces.links[0].text) && pieces.links[0].ltr, pieces.links);
  const arabic = await run(html('<a href="https://evil.example/">مرحبا</a>'));
  check('link só em árabe fica sem a ilha LTR', arabic.links[0] && !arabic.links[0].ltr, arabic.links);
  const contents = await run(html('<a href="https://evil.example/" style="display:contents;color:red">x</a>'));
  check('display: contents sai do CSS', !/contents/i.test(contents.out) && /color:\s*red/.test(contents.out), contents.out.slice(-120));
  const cssOverride = await run({ html: '<!doctype html><html><head><style>p{unicode-bidi:bidi-override;direction:rtl!important}p::before{content:"‮"}</style></head><body><p>abc</p></body></html>' });
  check('override e controle de direção no CSS saem', !/bidi-override/i.test(cssOverride.out) && !cssOverride.out.includes('‮') && !/direction:\s*rtl\s*!important/i.test(cssOverride.out), cssOverride.out.slice(0, 200));

  // Scripts, eventos, imagens remotas
  const hostile = await run(html('<img src="x" onerror="alert(1)"><script>alert(1)</script><iframe src="https://t.example/"></iframe><form action="https://t.example/"><input type="text" value="oi"></form><p>texto</p>'));
  check('scripts, on*, iframe e form saem', hostile.scripts === 0 && !hostile.anyOn && !/iframe|<form|onerror/i.test(hostile.out) && /oi/.test(hostile.visible), hostile.out.slice(-160));
  const remote = await run(html('<img src="https://t.example/p.gif"><table background="https://t.example/b.png"><tr><td>x</td></tr></table><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">'));
  check('imagem remota contada', remote.remote === 2, remote.remote);
  const consts = await js(`({ sandbox: MailSanitize.SANDBOX, off: MailSanitize.cspFor(false), on: MailSanitize.cspFor(true), large: MailSanitize.LARGE_TEXT })`);
  check('sandbox sem scripts nem mesma origem', consts.sandbox === 'allow-popups allow-popups-to-escape-sandbox', consts.sandbox);
  check('CSP sem imagens remotas', consts.off === "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; media-src data:; base-uri 'none'; form-action 'none'", consts.off);
  check('CSP com imagens só troca o img-src', consts.on === "default-src 'none'; img-src data: https: http:; style-src 'unsafe-inline'; font-src data:; media-src data:; base-uri 'none'; form-action 'none'", consts.on);
  const doc = await js(`(() => { const c = MailSanitize.prepare({ html: '<p>a</p>' }); return MailSanitize.srcdoc(c, false, { scheme: 'light', bg: '#fff', text: '#000', link: '#00f', quote: '#888' }); })()`);
  check('srcdoc: CSP no <meta> antes do e-mail e a ilha LTR', /^<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy"/.test(doc.html) && doc.html.includes('a[data-p-ltr]{direction:ltr!important;unicode-bidi:isolate!important}') && doc.csp === consts.off, doc.html.slice(0, 160));

  // Texto puro
  const plain = await run(text('Oi\n> citado\nVeja https://exemplo.com.br/a.\nx.com。itau.com.br\ninfo@example.jp。PDFを送ります\ncontato@evil.example\f.itau.com.br'));
  const hrefs = plain.links.map((l) => l.href);
  check('texto: linha citada em .q', /<span class="q">&gt; citado<\/span>/.test(plain.out), plain.out.slice(0, 120));
  check('texto: pontuação final fora do link', hrefs.includes('https://exemplo.com.br/a'), hrefs);
  check('texto: "x.com。itau.com.br" não liga o itau', !plain.links.some((l) => /itau/.test(l.text) && !/evil/.test(l.text)), plain.links);
  check('texto: "info@example.jp。PDFを…" liga o endereço', hrefs.includes('mailto:info@example.jp'), hrefs);
  check('texto: FF vira espaço (endereço não emenda)', hrefs.includes('mailto:contato@evil.example') && !plain.out.includes('\f'), hrefs);
  const big = await run(text(`${'linha https://exemplo.com.br/a\n'.repeat(18000)}`));
  check('texto grande: escapado, sem links, large', big.large && big.links.length === 0 && big.kind === 'text', { large: big.large, links: big.links.length });

  // Fotografia da saída do corpus (para comparar a versão antiga com a nova)
  const samples = [...DECEPTIVE.map(([n, m]) => [n, m]), ['rlo', rlo], ['bdo', bdo], ['pieces', pieces], ['contents', contents], ['hostile', hostile], ['remote', remote], ['plain', plain]];
  for (const [name, m] of samples) {
    const r = m.kind ? m : await run(m);
    SNAP.push({ name, kind: r.kind, out: r.out, remote: r.remote, large: r.large, deceptive: r.deceptive });
  }
  SNAP.push({ name: 'big', kind: big.kind, out: big.out.length, large: big.large });
}

// ---------- 2. citação recolhida ----------
const GMAIL = '<div dir="ltr">Combinado, até quinta.</div><br><div class="gmail_quote gmail_quote_container"><div dir="ltr" class="gmail_attr">Em qua., 3 de dez. de 2026 às 10:00, Ana &lt;ana@exemplo.test&gt; escreveu:<br></div><blockquote class="gmail_quote" style="margin:0px 0px 0px 0.8ex;border-left:1px solid rgb(204,204,204);padding-left:1ex">Vamos marcar a reunião?</blockquote></div>';
async function quotes() {
  const gmail = await run(html(GMAIL));
  check('citação: Gmail recolhe', gmail.collapsed && gmail.details.length === 1 && !gmail.details[0].open && gmail.details[0].summary === '•••' && gmail.details[0].title === 'Mostrar o texto citado', gmail.details);
  check('citação: o texto antes fica fora', gmail.visible.startsWith('Combinado') && /Vamos marcar/.test(gmail.visible), gmail.visible.slice(0, 80));

  const cite = await run(html('<p>Pode ser.</p><div class="moz-cite-prefix">Em 03/12/2026 10:00, Ana escreveu:<br></div><blockquote type="cite">Vamos marcar?</blockquote>'));
  check('citação: blockquote type=cite com atribuição recolhe', cite.collapsed && cite.details.length === 1 && cite.details[0].text > 10, cite.details);

  const outlook = await run(html('<div>Recebido, obrigado.</div><hr style="display:inline-block;width:98%" tabindex="-1"><div id="divRplyFwdMsg" dir="ltr"><b>De:</b> Ana<br><b>Enviado:</b> quarta<br><b>Para:</b> Bruno<br><b>Assunto:</b> Reunião</div><div>Vamos marcar?</div>'));
  check('citação: Outlook (#divRplyFwdMsg + hr + seguintes)', outlook.collapsed && outlook.details.length === 1 && outlook.visible.startsWith('Recebido'), outlook.details);
  check('citação: o hr do Outlook entra no recolhido', outlook.collapsed && /<details data-p-quote=""><summary[^>]*>•••<\/summary><hr/.test(outlook.out), outlook.out.slice(-400));

  const headers = await run(html('<p>Segue minha resposta.</p><div style="border-top:1px solid #ccc"><p><b>De:</b> Ana &lt;ana@exemplo.test&gt;<br><b>Enviada em:</b> quarta-feira, 3 de dezembro de 2026 10:00<br><b>Para:</b> Bruno<br><b>Assunto:</b> Reunião</p></div><p>Vamos marcar?</p>'));
  check('citação: bloco De:/Enviada em:/Para:/Assunto: recolhe', headers.collapsed && headers.details.length === 1, headers.details);

  const attribution = await run(html('<p>Ok!</p><p>On Wed, Dec 3, 2026 at 10:00 AM Ana &lt;ana@example.test&gt; wrote:</p><blockquote>Shall we meet?</blockquote>'));
  check('citação: "On … wrote:" + blockquote recolhe', attribution.collapsed && attribution.details.length === 1, attribution.details);

  const apple = await run(html('<div>Pode ser.</div><div><br><blockquote type="cite"><div>On Dec 3, 2026, at 10:00, Ana &lt;ana@example.test&gt; wrote:</div><br><div>Shall we meet?</div></blockquote></div>'));
  check('citação: Apple Mail (cite com a atribuição dentro) recolhe', apple.collapsed && apple.visible.startsWith('Pode ser'), apple.details);
  const desktop = await run(html('<div class="WordSection1"><p>Resposta curta.</p><div><div style="border:none;border-top:solid #E1E1E1 1.0pt"><p><b>De:</b> Ana<br><b>Enviado:</b> quarta-feira<br><b>Para:</b> Bruno<br><b>Assunto:</b> RE: Reunião</p></div></div><p>Vamos marcar?</p></div>'));
  check('citação: Outlook da área de trabalho (WordSection1) recolhe', desktop.collapsed && desktop.visible.startsWith('Resposta curta'), desktop.details);
  const enc = await run(html('<p>Para você ver.</p><div><p><b>De:</b> Ana<br><b>Enviado:</b> quarta<br><b>Para:</b> Bruno<br><b>Assunto:</b> ENC: Reunião</p></div><p>conteúdo</p>'));
  check('citação: cabeçalho de encaminhada (ENC:) não recolhe', !enc.collapsed, enc.details);
  const marked = await run(html('<p data-p-quote="">Oi</p><details data-p-quote><summary title="Mostrar o texto citado">•••</summary>x</details>'));
  check('citação: data-p-quote do e-mail sai mesmo sem citação', !marked.collapsed && !/data-p-quote/.test(marked.out) && /<details><summary/.test(marked.out), marked.out.slice(-200));

  const forward = await run(html('<p>Veja abaixo.</p><div class="gmail_quote">---------- Forwarded message ---------<br>De: Ana<br><blockquote>conteúdo</blockquote></div>'));
  check('citação: encaminhada não recolhe', !forward.collapsed && forward.details.length === 0, forward.details);
  const forwardPt = await run(html('<p>Veja abaixo.</p><div class="gmail_quote">---------- Mensagem encaminhada ---------<br>De: Ana<br><blockquote>conteúdo</blockquote></div>'));
  check('citação: "Mensagem encaminhada" não recolhe', !forwardPt.collapsed, forwardPt.details);

  const after = await run(html(`${GMAIL}<p>Texto depois da citação.</p>`));
  check('citação: com texto depois não recolhe', !after.collapsed && after.details.length === 0, after.details);
  const onlyQuote = await run(html('<div class="gmail_quote">Em qua., Ana escreveu:<blockquote class="gmail_quote">só citação</blockquote></div>'));
  check('citação: sem nada antes não recolhe', !onlyQuote.collapsed, onlyQuote.details);
  const inLink = await run(html('<p>Oi</p><a href="https://exemplo.test/"><div class="gmail_quote">Em qua., Ana escreveu:<blockquote class="gmail_quote">citação</blockquote></div></a>'));
  check('citação: dentro de <a> não recolhe', !inLink.collapsed, inLink.details);
  const tableRow = await run(html('<p>Oi</p><table><tbody><tr class="gmail_quote"><td>Em qua., Ana escreveu: citação</td></tr></tbody></table>'));
  check('citação: linha de tabela não recolhe', !tableRow.collapsed, tableRow.details);

  // O link enganoso dentro da parte recolhida continua no mapa (e o honesto não entra)
  const phishing = await run(html(`<p>Resposta.</p><div class="gmail_quote"><div class="gmail_attr">Em qua., Ana escreveu:</div><blockquote class="gmail_quote">Atualize em <a href="https://golpe.example.net/x">https://banco.example.com.br</a> e <a href="https://exemplo.test/ok">exemplo.test</a></blockquote></div>`));
  check('citação: link enganoso escondido ainda avisa', phishing.collapsed && phishing.links.find((l) => l.href === 'https://golpe.example.net/x' && l.quoted && l.ltr) && phishing.deceptive.some(([k]) => k === 'https://golpe.example.net/x') && !phishing.deceptive.some(([k]) => /exemplo\.test/.test(k)), { collapsed: phishing.collapsed, deceptive: phishing.deceptive, links: phishing.links });
  const shown = await warns(html(`<p>Resposta.</p><div class="gmail_quote"><div class="gmail_attr">Em qua., Ana escreveu:</div><blockquote class="gmail_quote"><a href="https://golpe.example.net/x">https://banco.example.com.br</a></blockquote></div>`), 'https://golpe.example.net/x');
  check('citação: findDeceptive acha o link recolhido', shown === 'banco.example.com.br', shown);

  // O <details> não abre sozinho nem por script do e-mail; o data-p-quote do e-mail sai
  const forged = await run(html(`<details data-p-quote open ontoggle="alert(1)"><summary>x</summary>falso</details><p>Oi</p><div class="gmail_quote">Em qua., Ana escreveu:<blockquote class="gmail_quote" onclick="this.parentNode.open=true">citação</blockquote></div><script>document.querySelector('details').open=true</script>`));
  check('citação: data-p-quote do e-mail sai, o nosso fica fechado', forged.collapsed && forged.details.length === 1 && !forged.details[0].open && forged.details[0].text > 0 && /falso/.test(forged.out) && /<details open="">/.test(forged.out), forged.details);
  check('citação: sem script nem on* no resultado', forged.scripts === 0 && !forged.anyOn, forged.out.slice(0, 200));
  const sd = await js(`(() => { const c = MailSanitize.prepare(${JSON.stringify(html(GMAIL))}); return MailSanitize.srcdoc(c, false, { scheme: 'light', bg: '#fff', text: '#000', link: '#00f', quote: '#888' }).html; })()`);
  check('citação: CSS do recolhido no HTML_BASE', /details\[data-p-quote\]/.test(sd) && sd.includes('a[data-p-ltr]{direction:ltr!important;unicode-bidi:isolate!important}'), sd.slice(0, 300));
  // O CSS do e-mail não alcança o "•••": regra que cita data-p-quote ou ::details-content sai; o resto perde para a
  // camada do HTML_BASE (renderizado de verdade, numa janela escondida)
  const styled = await run(html(`<style>html body details[data-p-quote]>summary{display:none!important}details::details-content{content-visibility:visible!important}p{color:#123}</style>${GMAIL}`));
  check('citação: regra do e-mail que mira data-p-quote/::details-content sai', styled.collapsed && !/details\[data-p-quote\]|details-content/.test(styled.out.replace(/<details data-p-quote="">/g, '')) && /color: ?rgb\(17, 34, 51\)|color: ?#123/.test(styled.out), styled.out.slice(0, 300));
  for (const [name, css] of [
    ['esconde o ••• (id na especificidade)', 'html body details:not(#a):not(#b)>summary{display:none!important}'],
    ['texto no ••• por ::after', 'html body details:not(#a):not(#b) summary::after{content:" Ver boleto"!important}'],
    ['••• com tamanho zero', 'html body details:not(#a):not(#b) summary{font-size:0!important;width:0!important;height:0!important;overflow:hidden!important;border:0!important;padding:0!important}'],
    ['abre o recolhido (filhos visíveis)', 'html body details:not(#a):not(#b)>*{display:block!important;content-visibility:visible!important}'],
  ]) {
    const r = await rendered(html(`<style>${css}</style>${GMAIL}`));
    check(`citação: CSS do e-mail não mexe no •••: ${name}`, r && r.collapsed && r.summaryShown && r.after === 'none' && !r.quotedShown, r);
  }

  // Citação enorme: recolhe e não demora; e o mesmo com muitos elementos (só os últimos 300 são olhados)
  const huge = await run(html(`<p>Ok.</p><div class="gmail_quote"><div class="gmail_attr">Em qua., Ana escreveu:</div><blockquote class="gmail_quote">${'<div>linha citada <a href="https://golpe.example.net/y">https://banco.example.com.br</a></div>'.repeat(3000)}</blockquote></div>`));
  check('citação: enorme recolhe com o aviso', huge.collapsed && huge.deceptive.some(([k]) => k === 'https://golpe.example.net/y') && huge.ms < 5000, { collapsed: huge.collapsed, ms: Math.round(huge.ms) });
  const nested = await run(html(`<p>Ok.</p>${'<blockquote type="cite">'.repeat(60)}fundo${'</blockquote>'.repeat(60)}`));
  check('citação: aninhada não trava', nested.ms < 5000, { ms: Math.round(nested.ms), collapsed: nested.collapsed });
  // Montado: 300 níveis e 400 mil nós vazios no fundo. Com a palavra que liga a busca ("wrote") custa quase o mesmo que
  // sem ela (a busca tem orçamento de nós; antes cada nível percorria a subárvore inteira: 5× mais)
  const built = (word) => `'<p>Ok${word}</p>' + '<div>'.repeat(300) + '<br> '.repeat(400000) + 'x' + '</div>'.repeat(300)`;
  const timed = (word) => js(`(() => { const html = ${built(word)}; const t0 = performance.now(); const c = MailSanitize.prepare({ html }); return { ms: Math.round(performance.now() - t0), collapsed: !!c.collapsed, kind: c.kind }; })()`);
  const control = await timed('');
  const worded = await timed(', wrote');
  check('citação: e-mail montado (300 níveis + 400 mil nós) não trava a busca', worded.kind === 'html' && worded.ms < control.ms * 2 + 400, { control, worded });

  // Texto puro: "Em … escreveu:" + 3 linhas ">" no fim
  const plain = await run(text('Combinado.\n\nEm qua., 3 de dez. de 2026 às 10:00, Ana <ana@exemplo.test> escreveu:\n> Vamos marcar?\n> Atualize em https://www.itau.com.br@golpe.example.net/\n> Abraço'));
  check('texto: citação no fim recolhe', plain.collapsed && plain.details.length === 1 && !plain.details[0].open && plain.visible.startsWith('Combinado'), plain.details);
  check('texto: link enganoso na citação recolhida avisa', plain.links.some((l) => l.quoted) && plain.deceptive.some(([k]) => /golpe\.example\.net/.test(k)), plain.deceptive);
  const plainTwo = await run(text('Ok.\n\nOn Wed, Dec 3, 2026 at 10:00 AM Ana <ana@example.test>\nwrote:\n> a\n> b\n> c'));
  check('texto: atribuição em duas linhas recolhe', plainTwo.collapsed, plainTwo.details);
  const original = await run(text('Ok.\n\n-----Original Message-----\n> a\n> b\n> c'));
  check('texto: -----Original Message----- recolhe', original.collapsed, original.details);
  const few = await run(text('Ok.\nEm qua., Ana escreveu:\n> a\n> b'));
  check('texto: só 2 linhas citadas não recolhe', !few.collapsed, few.details);
  const middle = await run(text('Ok.\nEm qua., Ana escreveu:\n> a\n> b\n> c\nE mais uma coisa.'));
  check('texto: com texto depois não recolhe', !middle.collapsed, middle.details);
  const large = await run(text(`Ok.\nEm qua., Ana escreveu:\n${'> linha\n'.repeat(80000)}`));
  check('texto grande nunca recolhe', large.large && !large.collapsed, { large: large.large, collapsed: large.collapsed });
}

// O srcdoc renderizado numa janela escondida (como o iframe da tela): o "•••" aparece, sem texto extra, e o recolhido não
async function rendered(message) {
  const doc = await js(`(() => { const c = MailSanitize.prepare(${JSON.stringify(message)}); return { collapsed: c.collapsed === true, html: MailSanitize.srcdoc(c, false, {}).html }; })()`);
  const file = path.join(PROFILE, `render-${Date.now()}-${Math.random().toString(36).slice(2)}.html`);
  fs.writeFileSync(file, doc.html);
  const view = new BrowserWindow({ show: false, width: 800, height: 600, webPreferences: { contextIsolation: true, sandbox: true } });
  try {
    await view.loadFile(file);
    const r = await view.webContents.executeJavaScript(`(() => {
      const d = document.querySelector('details[data-p-quote]');
      const s = d && d.querySelector(':scope > summary');
      const quoted = d ? Array.from(d.querySelectorAll('blockquote, p, div')).filter((n) => n.checkVisibility({ contentVisibilityAuto: true }) && n.getBoundingClientRect().height > 0).length : null;
      const box = s ? s.getBoundingClientRect() : null;
      return { open: d ? d.open : null, summaryShown: !!s && s.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && box.width > 8 && box.height > 8, after: s ? getComputedStyle(s, '::after').content : null, quotedShown: !!quoted };
    })()`);
    return { collapsed: doc.collapsed, ...r };
  } finally {
    view.destroy();
  }
}

async function main() {
  win = new BrowserWindow({ show: false, width: 800, height: 600, webPreferences: { contextIsolation: true, sandbox: true } });
  const page = path.join(PROFILE, 'index.html');
  fs.writeFileSync(page, `<!doctype html><html><head><meta charset="utf-8"><script src="${require('node:url').pathToFileURL(FILE).href}"></script></head><body></body></html>`);
  await win.loadFile(page);
  console.log(`== sanitize.js de: ${ROOT}`);
  const loaded = await js(`typeof MailSanitize === 'object'`);
  if (!loaded) throw new Error('sanitize.js não carregou');
  await corpus();
  const snapFile = process.env.MAIL_SANITIZE_SNAPSHOT;
  if (snapFile) {
    if (fs.existsSync(snapFile)) {
      const before = JSON.parse(fs.readFileSync(snapFile, 'utf8'));
      const diff = SNAP.filter((s, i) => JSON.stringify(s) !== JSON.stringify(before[i])).map((s) => s.name);
      check('corpus: saída idêntica à fotografia', diff.length === 0 && before.length === SNAP.length, diff);
    } else {
      fs.writeFileSync(snapFile, JSON.stringify(SNAP));
      console.log(`-- fotografia do corpus gravada (${SNAP.length} casos)`);
    }
  }
  const hasQuotes = await js(`MailSanitize.prepare({ text: 'x' }).collapsed !== undefined`);
  if (hasQuotes) await quotes();
  else console.log('-- versão sem citação recolhida: só o corpus de regressão');
}

app.whenReady().then(async () => {
  const started = Date.now();
  let crashed = null;
  try {
    await main();
  } catch (err) {
    crashed = err;
    console.log(`ERRO ${err && err.stack ? err.stack : err}`);
  }
  try {
    fs.rmSync(PROFILE, { recursive: true, force: true });
  } catch {}
  console.log(`\n${failures.length || crashed ? `FALHOU (${failures.length})` : 'OK'} em ${Math.round((Date.now() - started) / 1000)} s`);
  app.exit(failures.length || crashed ? 1 : 0);
});
