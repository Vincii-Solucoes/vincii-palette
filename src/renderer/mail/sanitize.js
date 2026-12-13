'use strict';
// HTML seguro para o corpo do e-mail (tela de e-mail do Palette). O HTML de um e-mail é hostil: rastreadores
// (imagem, CSS, prefetch…), JavaScript, formulários, links enganosos. Três camadas, como no harness que passou nos
// 23 vetores de rastreio sem nenhum vazamento:
//  1. Limpeza aqui, num documento inerte do DOMParser (nada carrega, nada roda): tira scripts, frames, objetos,
//     formulários, <link>/<meta>/<base>, atributos on*, URLs perigosas, srcset, url() remoto e @import do CSS…
//  2. iframe sem allow-scripts nem allow-same-origin, com a CSP no atributo csp (imposta pela página-mãe, o e-mail não
//     afrouxa) e repetida num <meta> no começo do srcdoc: por padrão só imagens data: (as inline do próprio e-mail).
//  3. A sessão da view cancela todo pedido http(s)/ws — só imagem passa, e só depois de "Mostrar imagens" (main).
// "Mostrar imagens" troca só o img-src da CSP; CSS remoto e @import continuam fora (não há como liberá-los).
const MailSanitize = (() => {
  const SANDBOX = 'allow-popups allow-popups-to-escape-sandbox';
  const cspFor = (images) =>
    `default-src 'none'; img-src ${images ? 'data: https: http:' : 'data:'}; style-src 'unsafe-inline'; font-src data:; media-src data:; base-uri 'none'; form-action 'none'`;

  // Elementos removidos com o conteúdo (o texto deles não interessa ou é perigoso de serializar de novo)
  const DROP = new Set([
    'script', 'noscript', 'template', 'link', 'meta', 'base', 'title', 'iframe', 'frame', 'frameset', 'noframes',
    'object', 'embed', 'applet', 'param', 'portal', 'fencedframe', 'video', 'audio', 'source', 'track', 'canvas',
    'select', 'datalist', 'option', 'optgroup', 'math', 'xmp', 'plaintext', 'noembed', 'xml', 'slot',
    // SVG: conteúdo HTML embutido, animação que troca atributos (href) e filtros que buscam imagem externa
    'foreignobject', 'animate', 'animatemotion', 'animatetransform', 'animatecolor', 'set', 'discard', 'feimage',
    'handler', 'listener',
  ]);
  // Atributos sempre removidos: buscam algo, enviam algo ou mudam o comportamento do documento
  const DROP_ATTRS = new Set([
    'action', 'formaction', 'formmethod', 'formtarget', 'formenctype', 'method', 'enctype', 'ping', 'srcset',
    'imagesrcset', 'imagesizes', 'sizes', 'srcdoc', 'poster', 'cite', 'longdesc', 'data', 'codebase', 'lowsrc', 'dynsrc',
    'manifest', 'profile', 'icon', 'archive', 'classid', 'autofocus', 'contenteditable', 'integrity', 'nonce',
    'crossorigin', 'referrerpolicy', 'target', 'download', 'http-equiv', 'is', 'popovertarget', 'popovertargetaction',
    'attributionsrc', 'fetchpriority', 'blocking', 'shadowrootmode', 'shadowrootdelegatesfocus', 'xmlns:xlink',
  ]);
  // Atributos de texto puro (nunca viram pedido): não passam pelo filtro de url()/barra invertida
  const TEXT_ATTRS = new Set(['alt', 'title', 'xlink:title', 'aria-label', 'aria-description', 'aria-roledescription', 'summary', 'abbr', 'label', 'placeholder']);
  const XLINK = 'http://www.w3.org/1999/xlink';
  const TEXT_INPUTS = new Set(['text', 'email', 'search', 'url', 'tel', 'number', 'submit', 'button', 'reset', 'date', 'time']);
  // Regras de CSS aceitas (por nome do construtor; o resto — @import, @property, @counter-style… — sai)
  const KEEP_RULES = new Set([
    'CSSStyleRule', 'CSSMediaRule', 'CSSSupportsRule', 'CSSFontFaceRule', 'CSSKeyframesRule', 'CSSKeyframeRule',
    'CSSPageRule', 'CSSMarginRule', 'CSSLayerBlockRule', 'CSSLayerStatementRule', 'CSSContainerRule', 'CSSScopeRule',
    'CSSStartingStyleRule', 'CSSNestedDeclarations',
  ]);
  // Valores de CSS recusados inteiros: variáveis e attr() (montam url() depois da limpeza), funções que aceitam URL em
  // string (image-set("…"), image("…"), src("…")), barra invertida (\75 rl( é url( escapado), antiguidades do IE e
  // controles de direção (content: "‮" antes de um link inverteria o texto dele na tela)
  const BAD_CSS_VALUE = /\bvar\(|\battr\(|image-set\(|\bimage\(|\bsrc\(|cross-fade\(|\belement\(|\bpaint\(|expression\(|\\|-moz-binding|behavior|[\u202a-\u202e\u2066-\u2069]/i;
  const FRAGMENT_URL = /^\s*url\(\s*["']?#[\w.:-]*["']?\s*\)\s*$/i;

  const isRemote = (value) => /^\s*https?:\/\//i.test(value || '');
  const isDataImage = (value) => /^\s*data:image\//i.test(value || '');

  /** URL http(s) normalizada (sem espaços/controles), ou null. */
  function httpUrl(value) {
    try {
      const url = new URL(String(value || '').trim());
      return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
    } catch {
      return null;
    }
  }

  /** Algum url() do valor aponta para fora (só data:image e #fragmento ficam)? Valor já serializado pelo CSSOM. */
  function hasForeignUrl(value) {
    const lower = value.toLowerCase();
    let index = lower.indexOf('url(');
    while (index !== -1) {
      const rest = value.slice(index + 4).trimStart();
      let target;
      if (rest[0] === '"' || rest[0] === "'") {
        const end = rest.indexOf(rest[0], 1);
        if (end < 0) return true;
        target = rest.slice(1, end);
      } else {
        const end = rest.indexOf(')');
        if (end < 0) return true;
        target = rest.slice(0, end);
      }
      target = target.trim();
      if (!/^data:image\//i.test(target) && !target.startsWith('#')) return true;
      index = lower.indexOf('url(', index + 4);
    }
    return false;
  }

  // Remoções "de segurança" da passada atual (elementos, atributos, declarações, regras). A segunda passada sobre o
  // resultado da primeira tem de dar zero: senão a serialização mudou a árvore (mXSS) e limpamos de novo.
  // Controles que forçam a direção (LRO, RLO) viram os que só embutem (LRE, RLE), que nunca põem letras latinas de trás
  // para a frente: com RLO, o texto "https://evil.com/rb.moc.uati//:sptth" aparecia como https://itau.com.br/moc.live//:sptth
  // e o aviso de link enganoso (que lê o texto na ordem lógica) não disparava. O mesmo vale para <bdo> e para
  // unicode-bidi: bidi-override/isolate-override no CSS, que saem.
  const HAS_OVERRIDE = /[\u202d\u202e]/;
  const unOverride = (text) => text.replace(/[\u202d\u202e]/g, (c) => (c === '\u202d' ? '\u202a' : '\u202b'));
  // Texto puro, nas linhas com link: os controles explícitos de direção (embutir, forçar, isolar) saem. O parágrafo é da
  // esquerda para a direita e, sem eles, trechos latinos nunca trocam de lugar na tela (com RLI e RLM, ".itau.com.br" escrito antes de
  // "contato@evil.com" aparecia depois dele, como se fosse o fim do endereço)
  const stripBidi = (text) => text.replace(/[\u202a-\u202e\u2066-\u2069]/g, '');
  const isBidiOverride = (prop, value) => prop === 'unicode-bidi' && /override/i.test(value);

  let removed = 0;

  /** Tira de uma declaração (inline ou regra) o que buscaria algo fora ou poderia montar uma URL depois. */
  function cleanDeclarations(style) {
    for (let i = style.length - 1; i >= 0; i--) {
      const prop = style.item(i);
      const value = style.getPropertyValue(prop);
      // display: contents tira a caixa do elemento: no link, a ilha da esquerda para a direita (HTML_BASE) some com ela
      if (prop.startsWith('--') || BAD_CSS_VALUE.test(value) || hasForeignUrl(value) || isBidiOverride(prop, value) || (prop === 'display' && /contents/i.test(value))) {
        style.removeProperty(prop);
        removed++;
      } else if ((prop === 'direction' || prop === 'unicode-bidi') && style.getPropertyPriority(prop)) {
        // Sem !important: o estilo base (links da esquerda para a direita, ver HTML_BASE) sempre vence
        style.setProperty(prop, value, '');
        removed++;
      }
    }
  }

  // Seletor do e-mail que mira o nosso "•••" (data-p-quote) ou o conteúdo de um <details> (::details-content): a regra
  // inteira sai — o e-mail não esconde o botão da citação nem mostra o recolhido fechado (1.6.0)
  const OUR_SELECTOR = /data-p-quote|details-content/i;
  const selectorOf = (rule) => {
    if (typeof rule.selectorText === 'string') return rule.selectorText;
    if (rule.constructor.name === 'CSSScopeRule') return `${rule.start || ''} ${rule.end || ''}`;
    return '';
  };

  function cleanRules(parent) {
    const rules = parent.cssRules;
    for (let i = rules.length - 1; i >= 0; i--) {
      const rule = rules[i];
      if (!KEEP_RULES.has(rule.constructor.name) || OUR_SELECTOR.test(selectorOf(rule))) {
        if (parent.constructor.name === 'CSSKeyframesRule') parent.deleteRule(rule.keyText);
        else parent.deleteRule(i);
        removed++;
        continue;
      }
      if (rule.style) cleanDeclarations(rule.style);
      if (rule.cssRules) cleanRules(rule);
    }
  }

  /**
   * CSS de um <style>: o parser do próprio Chromium (folha construída, nunca aplicada a documento nenhum — não busca
   * nada) normaliza escapes e comentários; @import nem entra. Serializa de volta sem "<" (não fecha o <style>).
   */
  function cleanCssText(text) {
    if (!text || !text.trim()) return '';
    let sheet;
    try {
      sheet = new CSSStyleSheet();
      sheet.replaceSync(text);
      cleanRules(sheet);
    } catch {
      return '';
    }
    return Array.from(sheet.cssRules, (rule) => rule.cssText).join('\n').replace(/</g, '\\3c ');
  }

  /** Estilo inline: mesmo filtro, pelo CSSStyleDeclaration do elemento (documento inerte). false = some o atributo. */
  function cleanInlineStyle(node) {
    const style = node.style;
    if (!style) return false;
    cleanDeclarations(style);
    const css = style.cssText;
    if (!css) return false;
    node.setAttribute('style', css);
    return true;
  }

  function cleanAttributes(node, name) {
    const isLink = name === 'a' || name === 'area';
    for (const attr of Array.from(node.attributes)) {
      const key = attr.name.toLowerCase();
      const value = attr.value;
      let keep = true;
      if (isLink && (key === 'target' || key === 'rel')) continue; // cleanLinks reescreve os dois
      if (key.startsWith('on') || DROP_ATTRS.has(key) || isBidiOverride(key, value)) keep = false;
      else if (key === 'style') keep = cleanInlineStyle(node);
      else if (TEXT_ATTRS.has(key) && HAS_OVERRIDE.test(value)) {
        attr.value = unOverride(value);
        removed++;
      }
      else if (key === 'src') {
        keep = name === 'img' && (isDataImage(value) || !!httpUrl(value));
        if (keep && !isDataImage(value)) node.setAttribute('src', httpUrl(value).href);
      } else if (key === 'background') {
        keep = isDataImage(value) || !!httpUrl(value);
        if (keep && !isDataImage(value)) node.setAttribute('background', httpUrl(value).href);
      } else if (key === 'href' || key === 'xlink:href') keep = name === 'a' || name === 'area' || /^\s*#[\w.:-]*\s*$/.test(value);
      else if (!TEXT_ATTRS.has(key) && /url\s*\(|\\|image-set\s*\(|expression\s*\(/i.test(value) && !FRAGMENT_URL.test(value)) keep = false;
      if (!keep && node.hasAttribute(attr.name)) {
        node.removeAttributeNode(attr);
        removed++;
      }
    }
  }

  /** Troca um controle de formulário por um elemento inerte, com os atributos de apresentação (botão vira span…). */
  function swapElement(node, tag, doc) {
    const next = doc.createElement(tag);
    for (const key of ['style', 'class', 'dir', 'align', 'width', 'height', 'bgcolor']) {
      if (node.hasAttribute(key)) next.setAttribute(key, node.getAttribute(key));
    }
    cleanAttributes(next, tag);
    node.replaceWith(next);
    return next;
  }

  /** Texto parece endereço de site ("banco.com.br", "https://…")? Devolve o host, para comparar com o destino. */
  const FILE_EXT = /^(pdf|docx?|xlsx?|pptx?|odt|ods|jpe?g|png|gif|webp|zip|rar|7z|txt|csv|html?|php|aspx?|jsp|js|css|mp3|mp4|mov|exe|msi|dmg|apk)$/i;
  // Pontuação e símbolos em volta da palavra saem ("(banco.com.br)", “banco.com.br”, »banco.com.br«, 「banco.com.br」,
  // →banco.com.br, banco.com.br., Americanas.com™); o "@" do começo fica ("@vincii.solucoes" é um perfil), e também o
  // símbolo que na tela é uma letra (ⓘⓣⓐⓤ.ⓒⓞⓜ.ⓑⓡ: o NFKC faz dele a letra; ™ vira "TM", duas, e sai). Caractere a
  // caractere: uma regex [...]+$ aqui recomeçava a cada ponto de uma sequência longa (quadrático)
  const EDGE = /^[\p{P}\p{S}]$/u;
  const LETTERLIKE = /^[\p{L}\p{N}]$/u;
  const isEdge = (c) => EDGE.test(c) && !LETTERLIKE.test(c.normalize('NFKC'));
  function trimEdges(t) {
    const cps = Array.from(t);
    let start = 0;
    let end = cps.length;
    while (start < end && cps[start].normalize('NFKC') !== '@' && isEdge(cps[start])) start++;
    while (end > start && isEdge(cps[end - 1])) end--;
    return start === 0 && end === cps.length ? t : cps.slice(start, end).join('');
  }
  // Pontos que o navegador lê como "." num endereço (ideográfico, de largura total, de meia largura) e os que só parecem
  // ponto na tela (܁ ܂ ꘎ 𐩐, e os zeros arábicos ٠ ۰ fora de texto arábico — dentro dele são dígitos: رمضان١٤٤٠هـ;
  // ․ e ﹒ o NFKC já troca)
  const DOT_VARIANTS = /[。．｡܁܂꘎\u{10A50}]|(?<!\p{sc=Arab})[٠۰](?!\p{sc=Arab})/gu;
  // O que a tela mostra, como o navegador lê: formas de compatibilidade (letras, pontos, "＠" e pontuação de largura
  // total: "ｗｗｗ．ｂａｎｃｏ") e pontos parecidos viram os comuns; acento solto (´ ¨ ‾ ‗), que o NFKC faz espaço + acento,
  // sai (não separa a palavra: na tela ela continua uma só)
  const compat = (t) => t.normalize('NFKC').replace(/\s\p{M}*/gu, '').replace(DOT_VARIANTS, '.');
  const SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;
  const HOST_PART = /^[\p{L}\p{N}\p{M}.\-_+@]$/u;
  const HOST_AT = /(?:www\.)?((?:[\p{L}\p{N}-]+\.)+([\p{L}]{2,24}))(?::\d+)?(?=$|[/?#\\|]|[^\x00-\x7f\p{L}\p{N}\p{M}])/uy;
  function hostOf(name) {
    try {
      const host = new URL(`http://${name}`).hostname;
      return host && host.includes('.') ? host : null;
    } catch {
      return null;
    }
  }
  function textHost(text, atStart = false) {
    const s = String(text || '');
    // Tamanho antes de qualquer regex: nenhum endereço de verdade passa disso, e o resto fica com custo limitado
    if (s.length > 2100) return null;
    let t = trimEdges(s.trim());
    if (!t || t.length > 2048 || /\s/.test(t) || /^mailto:/i.test(t)) return null;
    if (/[^\x00-\x7f]/.test(t)) {
      t = trimEdges(compat(t));
      if (!t) return null;
    }
    const scheme = SCHEME.exec(t);
    if (scheme) {
      try {
        const host = new URL(t).hostname;
        return host && host.includes('.') ? host : null;
      } catch {
        // URL inválida depois do host (porta 65536, "|", "^"): o host que a tela mostra vai até o primeiro caractere
        // que não é de host
        const m = /^((?:[\p{L}\p{N}-]+\.)+[\p{L}]{2,24})(?:[^\p{L}\p{N}.\-].*)?$/u.exec(t.slice(scheme[0].length));
        return m ? hostOf(m[1]) : null;
      }
    }
    // Sem esquema, o endereço pode vir depois de um rótulo ou símbolo colado ("Site:itau.com.br", "→itau.com.br"): vale
    // o primeiro que aparecer, no começo ou depois de um caractere que não é de host — menos "@" (e-mail não é endereço
    // de site), "_" e "+" (nomes de arquivo, "joao.silva+news@…"). O host que a tela mostra vai até / ? # \ | ou até um
    // caractere fora do ASCII que não é letra, dígito nem acento (as barras parecidas): em "itau.com.br∕login.evil.com"
    // (barra de divisão) é itau.com.br, não o host da URL. Outra pontuação ASCII não termina o host
    // ("foto.perfil_2024.jpg", "joao.silva+news@gmail.com" e "Relatorio.Final(1).pdf" não são endereços)
    let start = true;
    for (let i = 0; i < t.length; ) {
      if (start) {
        HOST_AT.lastIndex = i;
        const m = HOST_AT.exec(t);
        if (m && (/^www\./i.test(m[0]) || !FILE_EXT.test(m[2]))) {
          const host = hostOf(m[1]);
          if (host) return host;
        }
        if (atStart) return null;
      }
      const c = String.fromCodePoint(t.codePointAt(i));
      start = !HOST_PART.test(c);
      i += c.length;
    }
    return null;
  }
  const bareHost = (host) => host.toLowerCase().replace(/\.$/, '').replace(/^www\./, '');
  /** Mesmo site: igual, ou um é subdomínio do outro (exemplo.com.br × mail.exemplo.com.br). */
  function sameSite(a, b) {
    const x = bareHost(a);
    const y = bareHost(b);
    return x === y || x.endsWith(`.${y}`) || y.endsWith(`.${x}`);
  }
  /** Chaves de busca de um link: o href normalizado e, por garantia, esquema+host+caminho (o Chromium pode codificar
   *  a URL do clique de outro jeito). */
  const linkKeys = (url) => [url.href, `${url.protocol}//${url.host}${url.pathname}`];

  function linkUrl(raw) {
    if (raw == null) return null;
    try {
      const url = new URL(String(raw).trim());
      return ['http:', 'https:', 'mailto:'].includes(url.protocol) ? url : null;
    } catch {
      return null;
    }
  }

  // Caracteres invisíveis (formatação e "ignoráveis": espaço de largura zero, hífen suave, ZWJ, marcas de direção,
  // preenchimento hangul…) saem antes de procurar o endereço: "banco" + hífen suave + ".com.br" aparece na tela como
  // banco.com.br
  const INVISIBLE = /[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;
  // Palavra que pode ser endereço: tem ponto ou algo fora do ASCII (ponto de largura total, letra acentuada…)
  const MAYBE_HOST = /[.\u0080-\uFFFF]/;
  // Controles C0/C1 (fora tabulação e quebra de linha): uns têm largura zero no Chromium (backspace, e FF e CR em
  // white-space: pre), outros aparecem como um espaço. O texto com eles é lido das duas formas, emendado e separado
  // (deceptiveShown): "itau.com.br" + &#8; e "itau.com.br" + &#11; + "24h" avisam
  const HAS_CONTROL = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/;
  const CONTROLS = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g;

  /** Primeira palavra do texto que parece endereço de outro site que o destino (o host dela), ou null. */
  function foreignHost(text, target) {
    const clean = text.replace(INVISIBLE, '');
    // Palavras separadas por espaço (\s já inclui os espaços Unicode) ou pelo "espaço" do braile, que aparece em branco
    const words = /[^\s\u2800]+/g;
    let match;
    while ((match = words.exec(clean))) {
      const word = match[0];
      if (word.length > 2100 || !MAYBE_HOST.test(word)) continue;
      const host = textHost(word);
      if (host && !sameSite(host, target)) return host;
    }
    return null;
  }

  // Texto que é uma URL ou um endereço para o mesmo site do destino: o host que a tela mostra tem de ser o host de
  // verdade. "https://itau.com.br∕login.evil.com" (barra de divisão, não "/") leva para itau.com.xn--brlogin-….evil.com,
  // e "https://itau.com.br%2E%65%76%69%6C.com" para itau.com.br.evil.com, mas na tela os dois parecem o itau.com.br com
  // um caminho; "https://www.itau.com.br@evil.com/" leva para evil.com. O navegador mostraria o host real só depois de
  // abrir; aqui o aviso de link enganoso diz antes. Vale também para um endereço com acento de verdade (pão.com.br, que
  // vira xn--…): o aviso só pede confirmação. Palavra a palavra, comparando o que a palavra mostra (formas de
  // compatibilidade e pontos parecidos trocados, como o navegador faz) com o host que o navegador abriria.
  function urlHost(word) {
    try {
      const url = new URL(SCHEME.test(word) ? word : `http://${word}`);
      return url.protocol === 'http:' || url.protocol === 'https:' ? url.hostname : null;
    } catch {
      return null;
    }
  }
  function shownHost(text, target) {
    const clean = text.replace(INVISIBLE, '');
    const words = /[^\s\u2800]+/g;
    let match;
    while ((match = words.exec(clean))) {
      const word = match[0];
      if (word.length > 2100) continue;
      // A palavra como a tela mostra (compat: "https://www.itau.com.br＠evil.com" com ＠ de largura total é o @)
      let core = trimEdges(word);
      if (/[^\x00-\x7f]/.test(core)) core = trimEdges(compat(core));
      if (!core) continue;
      // Com esquema ou www., ou um endereço sem eles ("іtau.com.br" com i cirílico, que leva para xn--tau-…)
      // (só no começo da palavra: em "楽天市場（www.rakuten.co.jp）" o endereço é o que vem depois do parêntese)
      if (!/^(?:[a-z][a-z0-9+.-]*:\/\/|www\.)/i.test(core) && !textHost(core, true)) continue;
      const host = urlHost(core);
      if (!host || !sameSite(host, target)) continue;
      const shown = core.replace(SCHEME, '').split(/[/?#\\]/)[0];
      const visible = shown.replace(/:\d*$/, '');
      if (bareHost(visible) !== bareHost(host)) return shown.slice(0, 120);
    }
    return null;
  }
  // Usuário na URL (https://www.itau.com.br@evil.com): o que vem antes do @ é o que parece o site
  function userinfoShown(url) {
    let user = url.username;
    try {
      user = decodeURIComponent(user);
    } catch {}
    return (user || url.host).slice(0, 120);
  }
  /** O link é enganoso? Devolve o que ele parece mostrar (para o aviso), ou null. */
  function deceptiveShown(texts, url) {
    if (url.protocol === 'mailto:') return null;
    const readings = [];
    for (const text of texts) {
      if (HAS_CONTROL.test(text)) readings.push(text.replace(CONTROLS, ''), text.replace(CONTROLS, ' '));
      else readings.push(text);
    }
    texts = readings;
    for (const text of texts) {
      const shown = foreignHost(text, url.hostname);
      if (shown) return shown;
    }
    for (const text of texts) {
      const shown = shownHost(text, url.hostname);
      if (shown) return shown;
    }
    return url.username || url.password ? userinfoShown(url) : null;
  }

  const TITLE_ATTRS = ['title', 'xlink:title'];
  const LINK_INNER_ATTRS = ['title', 'xlink:title', 'href', 'xlink:href'];

  /**
   * Prepara o conteúdo do link e devolve o texto que ele mostra. Tira os title de dentro (o Chromium mostra o title do
   * elemento mais interno, que esconderia o destino real que o link mostra ao passar o mouse) e desfaz link dentro de
   * link (só dá para montar com <svg> ou <marquee>; o de dentro vira texto do de fora — é o de fora que o clique abre —
   * e cada trecho do e-mail é lido por um link só, sem custo quadrático). O texto: os textos e o alt das imagens (aparece
   * com as imagens bloqueadas), em duas leituras — emendado, como a tela mostra ("banco" + "<b>.com.br</b>"), e
   * separado por elemento (um pedaço escondido colado — "banco.com.br<span hidden>.golpe.net</span>" — não transforma o
   * endereço no do destino; nem um texto de <style> grudado antes dele).
   */
  function readLink(link) {
    // [*|title] pega o title e o xlink:title do SVG; pelo nome qualificado sai também o escrito à mão num elemento HTML
    for (const node of link.querySelectorAll('[*|title], a')) {
      for (const key of node.localName === 'a' ? LINK_INNER_ATTRS : TITLE_ATTRS) {
        while (node.hasAttribute(key)) {
          node.removeAttribute(key);
          removed++;
        }
      }
    }
    const show = link.querySelector('img[alt]') ? NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT : NodeFilter.SHOW_TEXT;
    const walker = link.ownerDocument.createTreeWalker(link, show);
    const parts = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.nodeType === 3) {
        if (node.parentNode.localName !== 'style') parts.push(node.data);
      } else if (node.localName === 'img' && node.hasAttribute('alt')) parts.push(node.getAttribute('alt'));
    }
    return parts.length > 1 ? [parts.join(''), parts.join(' ')] : parts;
  }

  // Dentro do link, marcas e controles de direção saem: com eles (e com dir/bdi nos pedaços) trechos latinos trocavam de
  // lugar na tela — ".br/login" + ".com" + "https://itau" num contexto da direita para a esquerda aparecia como
  // https://itau.com.br/login, e o aviso lê a ordem lógica. O HTML_BASE ainda põe cada link da esquerda para a direita.
  const LINK_BIDI = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;
  const LINK_BIDI_ALL = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
  function stripLinkBidi(link) {
    const walker = link.ownerDocument.createTreeWalker(link, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!LINK_BIDI.test(node.data)) continue;
      node.data = node.data.replace(LINK_BIDI_ALL, '');
      removed++;
    }
    // O alt das imagens também (aparece no lugar delas, com as imagens bloqueadas)
    for (const img of link.querySelectorAll('img[alt]')) {
      const alt = img.getAttribute('alt');
      if (!LINK_BIDI.test(alt)) continue;
      img.setAttribute('alt', alt.replace(LINK_BIDI_ALL, ''));
      removed++;
    }
  }

  // Letra ou dígito fora das escritas da direita para a esquerda: o texto do link pode mostrar um endereço latino e
  // precisa da ilha da esquerda para a direita (HTML_BASE). Link só em árabe, hebraico… fica na direção dele.
  const RTL_SCRIPTS = /[\p{sc=Arab}\p{sc=Hebr}\p{sc=Syrc}\p{sc=Thaa}\p{sc=Nkoo}\p{sc=Samr}\p{sc=Mand}\p{sc=Adlm}\p{sc=Rohg}\p{sc=Yezi}]/gu;
  const needsLtr = (texts) => texts.some((text) => /[\p{L}\p{N}]/u.test(text.replace(RTL_SCRIPTS, '')));

  function cleanLinks(doc, deceptive) {
    for (const link of doc.querySelectorAll('a, area')) {
      const raw = link.getAttribute('href') ?? link.getAttribute('xlink:href');
      link.removeAttribute('xlink:href');
      for (const key of ['rel', 'target', 'ping', 'download', 'referrerpolicy', 'hreflang', 'type']) link.removeAttribute(key);
      const url = linkUrl(raw);
      if (!url) {
        link.removeAttribute('href');
        continue;
      }
      const area = link.localName.toLowerCase() === 'area';
      if (!area) stripLinkBidi(link);
      const texts = area ? [link.getAttribute('alt') || ''] : readLink(link);
      const tip = url.protocol === 'mailto:' ? url.href.slice(7) : url.href;
      link.setAttribute('href', url.href);
      link.setAttribute('target', '_blank');
      link.setAttribute('rel', 'noopener noreferrer');
      link.setAttribute('title', tip);
      // <a> do SVG mostra o xlink:title, não o title: os dois ficam com o destino
      if (link.namespaceURI === 'http://www.w3.org/2000/svg') link.setAttributeNS(XLINK, 'xlink:title', tip);
      if (!area && needsLtr(texts)) link.setAttribute('data-p-ltr', '');
      if (url.protocol === 'mailto:') continue;
      // Palavra a palavra: "Acesse banco.com.br", ou o endereço com " x" escondido depois, também avisam
      const shown = deceptiveShown(texts, url);
      if (shown) {
        for (const key of linkKeys(url)) deceptive.set(key, { shown, host: url.hostname, url: url.href });
      }
    }
  }

  /** RLO/LRO nos textos viram RLE/LRE (ver unOverride). */
  function neutralizeOverrides(doc) {
    const walker = doc.createTreeWalker(doc.documentElement, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.parentNode.localName === 'style' || !HAS_OVERRIDE.test(node.data)) continue;
      node.data = unOverride(node.data);
      removed++;
    }
  }

  function removeComments(doc) {
    const walker = doc.createTreeWalker(doc, NodeFilter.SHOW_COMMENT | NodeFilter.SHOW_PROCESSING_INSTRUCTION);
    const dead = [];
    while (walker.nextNode()) dead.push(walker.currentNode);
    for (const node of dead) node.remove();
    removed += dead.length;
  }

  /** Uma passada de limpeza: HTML → { html (documento sem nossos metas), remote, deceptive, empty, removed }. */
  function cleanOnce(html) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const deceptive = new Map();
    removed = 0;
    removeComments(doc);
    if (!doc.body || doc.body.localName !== 'body') {
      // <frameset> no lugar do <body>: não há corpo para mostrar
      const body = doc.createElement('body');
      if (doc.body) doc.body.replaceWith(body);
      else doc.documentElement.append(body);
      removed++;
    }
    for (const attr of Array.from(doc.documentElement.attributes)) {
      if (attr.name !== 'lang' && attr.name !== 'dir') doc.documentElement.removeAttributeNode(attr);
    }
    if (doc.documentElement.hasAttribute('dir') && !doc.body.hasAttribute('dir')) doc.body.setAttribute('dir', doc.documentElement.getAttribute('dir'));
    for (const node of Array.from(doc.querySelectorAll('*'))) {
      if (!node.isConnected) continue; // dentro de algo já removido
      const name = node.localName.toLowerCase();
      if (name === 'html' || name === 'head') continue;
      if (DROP.has(name)) {
        node.remove();
        removed++;
        continue;
      }
      if (name === 'form' || name === 'button' || name === 'input' || name === 'textarea') removed++;
      if (name === 'form') {
        node.replaceWith(...node.childNodes); // o conteúdo fica (e-mails usam <form> como contêiner)
        continue;
      }
      if (name === 'bdo') {
        // Força a direção do conteúdo (dir=rtl põe o texto latino de trás para a frente): vira <span> sem dir
        const span = swapElement(node, 'span', doc);
        span.removeAttribute('dir');
        span.append(...node.childNodes);
        removed++;
        continue;
      }
      if (name === 'button') {
        const span = swapElement(node, 'span', doc);
        span.append(...node.childNodes);
        continue;
      }
      if (name === 'input') {
        const type = (node.getAttribute('type') || 'text').toLowerCase();
        const value = node.getAttribute('value') || '';
        if (TEXT_INPUTS.has(type) && value.trim()) swapElement(node, 'span', doc).textContent = value;
        else node.remove();
        continue;
      }
      if (name === 'textarea') {
        const div = swapElement(node, 'div', doc);
        div.style.whiteSpace = 'pre-wrap';
        div.textContent = node.textContent;
        continue;
      }
      cleanAttributes(node, name);
      if (name === 'style') {
        const css = cleanCssText(node.textContent);
        for (const attr of Array.from(node.attributes)) if (attr.name !== 'media') node.removeAttributeNode(attr);
        if (css) node.textContent = css;
        else if (node.textContent.trim()) {
          node.remove();
          removed++;
        } else node.remove();
      }
    }
    neutralizeOverrides(doc);
    cleanLinks(doc, deceptive);
    // Só <style> fica no <head>; o resto do head do e-mail já saiu acima
    for (const node of Array.from(doc.head.childNodes)) {
      if (node.nodeType === 1 && node.localName === 'style') continue;
      if (node.nodeType === 1) removed++;
      node.remove();
    }
    let remote = 0;
    for (const img of doc.querySelectorAll('img[src]')) if (isRemote(img.getAttribute('src'))) remote++;
    for (const node of doc.querySelectorAll('[background]')) if (isRemote(node.getAttribute('background'))) remote++;
    const images = doc.querySelectorAll('img').length;
    const shell = doc.body.cloneNode(false);
    const out = `<!doctype html><html><head>${doc.head.innerHTML}</head>${shell.outerHTML.slice(0, -'</body>'.length)}${doc.body.innerHTML}</body></html>`;
    const empty = !doc.body.textContent.trim() && !images;
    return { html: out, remote, deceptive, empty, removed };
  }

  /**
   * Limpa o HTML do e-mail. Serializar e reinterpretar HTML pode mudar a árvore (mXSS: o que era texto vira elemento).
   * Por isso a saída de cada passada é limpa de novo: quando a passada seguinte não precisa remover nada, a saída
   * anterior reinterpretada já é limpa e é ela que vai para o iframe (o parser dele é o mesmo, também sem scripts).
   * Sem estabilizar em 4 passadas, o chamador mostra o texto puro.
   */
  function cleanHtml(html) {
    let pass = cleanOnce(String(html || ''));
    for (let i = 0; i < 3; i++) {
      const next = cleanOnce(pass.html);
      if (next.removed === 0) return { ok: true, html: pass.html, remote: next.remote, deceptive: next.deceptive, empty: next.empty };
      pass = next;
    }
    return { ok: false, html: '', remote: 0, deceptive: new Map(), empty: true };
  }

  // ---------- texto citado recolhido (1.6.0) ----------
  // A citação do fim da resposta (o histórico que o programa do remetente cola embaixo) vira um <details data-p-quote>
  // fechado, com "•••" para abrir: só acrescenta um invólucro, nada sai. Depois do cleanHtml, num documento inerte novo:
  // o data-p-quote que o e-mail trouxe sai antes (só o nosso tem a marca e o CSS dela); só a citação do FIM, com algo
  // visível antes, fora de link e num pai onde <details> não muda de lugar ao reinterpretar; encaminhada nunca. O
  // resultado passa por mais um cleanOnce: sem nada a remover e com o mesmo número de invólucros (fechados, com o nosso
  // summary), vale — e o remote e o mapa de links enganosos vêm dessa passada, que vê os links escondidos na citação
  // (o aviso continua valendo para eles). Senão fica o HTML sem recolher.
  const QUOTE_TITLE = 'Mostrar o texto citado';
  const QUOTE_SCAN = 300; // nós olhados no fim do documento, no máximo
  const QUOTE_PARENTS = new Set(['body', 'div', 'td', 'th', 'blockquote', 'section', 'article', 'main', 'center', 'li', 'dd']);
  const QUOTE_CLASSES = ['gmail_quote', 'gmail_quote_container', 'yahoo_quoted', 'protonmail_quote'];
  const QUOTE_HINT = /gmail_quote|yahoo_quoted|protonmail_quote|divRplyFwdMsg|moz-cite-prefix|type="cite"|escreveu|wrote|escribió|écrit|schrieb|Assunto|Subject|data-p-quote/i;
  const ATTRIBUTION = /^(?:Em|On|El|Le|Am)\s[\s\S]{0,400}?(?:escreveu|wrote|escribió|a écrit|schrieb)\s*:$/i;
  const FORWARD = /mensagem encaminhada|forwarded message|begin forwarded message|mensaje reenviado|message transféré|weitergeleitete nachricht|(?:assunto|subject)\s*:\s*(?:enc|fwd?|tr|wg|rv)\s*:/i;
  const HEADER_FROM = /^(?:De|From)\s*:/i;
  const HEADER_ALL = [/(?:^|\s)(?:Enviad[ao](?: em)?|Sent|Data|Date)\s*:/i, /(?:^|\s)(?:Para|To)\s*:/i, /(?:^|\s)(?:Assunto|Subject)\s*:/i];
  const squash = (t) => t.replace(/\s+/g, ' ').trim();
  // Só depois de um hasText(node) falso, que já pagou a subárvore no orçamento
  const hasImage = (node) => node.localName === 'img' || !!node.querySelector('img');
  // Orçamento da busca (findQuote): nós visitados por hasText e leadText (elementos também). Um e-mail montado com
  // centenas de níveis e milhares de nós vazios no fundo fazia cada nível percorrer a subárvore inteira de novo
  // (segundos no fio da tela a cada abertura); acima do orçamento a busca desiste e a citação fica à vista.
  const QUOTE_WORK = 200000;
  const OVER_BUDGET = new Error('orçamento da citação');
  let quoteWork = 0;
  const spend = () => {
    if (++quoteWork > QUOTE_WORK) throw OVER_BUDGET;
  };
  // O texto do começo do nó (até max caracteres, sem o de <style>) e se ele tem algum texto: param cedo, sem montar o
  // textContent inteiro de um nó grande a cada passo
  function leadText(node, max) {
    if (node.nodeType === 3) return node.data.slice(0, max);
    let text = '';
    const walker = node.ownerDocument.createTreeWalker(node, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    // Um espaço entre os textos: "<b>De:</b> Ana<br><b>Enviado:</b>" não vira "AnaEnviado:"
    for (let t = walker.nextNode(); t && text.length < max; t = walker.nextNode()) {
      spend();
      if (t.nodeType === 3 && t.parentNode.localName !== 'style') text += `${t.data} `;
    }
    return text.slice(0, max);
  }
  function hasText(node) {
    if (node.nodeType === 3) return !!node.data.trim();
    const walker = node.ownerDocument.createTreeWalker(node, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      spend();
      if (t.nodeType === 3 && t.parentNode.localName !== 'style' && t.data.trim()) return true;
    }
    return false;
  }
  // Nó que não aparece como conteúdo: espaço, <br>, <style>, elemento sem texto nem imagem
  const isFiller = (node) => {
    if (node.nodeType === 3) return !node.data.trim();
    if (node.nodeType !== 1) return true;
    if (node.localName === 'br' || node.localName === 'style') return true;
    return !hasText(node) && !hasImage(node);
  };
  const shownBefore = (node, body) => {
    for (let n = node; n && n !== body; n = n.parentNode) {
      for (let p = n.previousSibling; p; p = p.previousSibling) {
        if (p.nodeType === 3 ? p.data.trim() : p.nodeType === 1 && p.localName !== 'style' && (hasText(p) || hasImage(p))) return true;
      }
    }
    return false;
  };
  const prevContent = (node) => {
    let p = node.previousSibling;
    while (p && isFiller(p)) p = p.previousSibling;
    return p;
  };
  const nextContent = (node) => {
    let n = node.nextSibling;
    while (n && isFiller(n)) n = n.nextSibling;
    return n;
  };
  const shortText = (node) => {
    const text = node.nodeType === 1 ? leadText(node, 601) : '';
    return text.length <= 600 ? squash(text) : null;
  };
  const isAttribution = (node) => {
    if (!node || node.nodeType !== 1) return false;
    if (node.classList.contains('moz-cite-prefix')) return true;
    const text = shortText(node);
    return !!text && ATTRIBUTION.test(text);
  };

  /** O que este filho do pai é: { start (o 1º nó a recolher), last (tem de ser o último conteúdo do pai) } ou null. */
  function quoteCandidate(node) {
    if (node.nodeType !== 1) return null;
    if (QUOTE_CLASSES.some((c) => node.classList.contains(c))) return { start: node, last: true };
    if (node.id === 'divRplyFwdMsg') {
      // Outlook: a linha (<hr>) e o #appendonsend antes do cabeçalho entram; o corpo citado vem nos irmãos seguintes
      const prevElement = (n) => {
        let p = n.previousSibling;
        while (p && p.nodeType === 3 && !p.data.trim()) p = p.previousSibling;
        return p && p.nodeType === 1 ? p : null;
      };
      let start = node;
      let p = prevElement(start);
      if (p && p.localName === 'hr') {
        start = p;
        p = prevElement(start);
      }
      if (p && p.id === 'appendonsend') start = p;
      return { start, last: false };
    }
    if (node.localName === 'blockquote' && (node.getAttribute('type') || '').toLowerCase() === 'cite') {
      const p = prevContent(node);
      return { start: isAttribution(p) ? p : node, last: true };
    }
    // "Em … escreveu:" seguido de um <blockquote> que fecha o pai
    if (isAttribution(node)) {
      const n = nextContent(node);
      if (n && n.nodeType === 1 && n.localName === 'blockquote' && !nextContent(n)) return { start: node, last: false };
      return null;
    }
    // Bloco de cabeçalho (Outlook e outros): começa com De:/From: e tem Enviado/Data, Para e Assunto
    const head = squash(leadText(node, 600));
    if (HEADER_FROM.test(head) && HEADER_ALL.every((re) => re.test(head))) return { start: node, last: false };
    return null;
  }

  /** A citação do fim do documento: { parent, start } ou null. Vale a primeira achada, de fora para dentro. */
  function findQuote(doc) {
    quoteWork = 0;
    try {
      return searchQuote(doc);
    } catch (err) {
      if (err === OVER_BUDGET) return null;
      throw err;
    }
  }
  function searchQuote(doc) {
    let budget = QUOTE_SCAN;
    let parent = doc.body;
    while (parent && budget > 0) {
      let content = null; // o último filho que é conteúdo (onde descer se este nível não tiver citação)
      let found = null;
      let trailing = true;
      for (let node = parent.lastChild; node && budget > 0; node = node.previousSibling) {
        budget--;
        if (isFiller(node)) continue;
        const candidate = quoteCandidate(node);
        if (candidate) {
          found = candidate.last && !trailing ? 'late' : candidate;
          break;
        }
        if (!content) content = node;
        trailing = false;
      }
      if (found === 'late') return null;
      if (found) {
        const start = found.start;
        const okParent = QUOTE_PARENTS.has(parent.localName) && !parent.closest('a');
        if (!okParent || !shownBefore(start, doc.body)) return null;
        let text = '';
        for (let n = start; n && text.length < 600; n = n.nextSibling) text += n.nodeType === 1 || n.nodeType === 3 ? leadText(n, 600) : '';
        if (FORWARD.test(text.slice(0, 600))) return null;
        return { parent, start };
      }
      parent = content && content.nodeType === 1 ? content : null;
    }
    return null;
  }

  function serialize(doc) {
    const shell = doc.body.cloneNode(false);
    return `<!doctype html><html><head>${doc.head.innerHTML}</head>${shell.outerHTML.slice(0, -'</body>'.length)}${doc.body.innerHTML}</body></html>`;
  }

  function quoteWrapper(doc) {
    const details = doc.createElement('details');
    details.setAttribute('data-p-quote', '');
    const summary = doc.createElement('summary');
    summary.setAttribute('title', QUOTE_TITLE);
    summary.setAttribute('aria-label', QUOTE_TITLE);
    summary.textContent = '•••';
    details.append(summary);
    return details;
  }

  /** Os invólucros do documento são só os nossos, fechados, com o nosso summary, e são `want`? */
  function wrappersOk(html, want) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const list = Array.from(doc.querySelectorAll('[data-p-quote]'));
    return list.length === want && list.every((d) => {
      const first = d.firstElementChild;
      return d.localName === 'details' && !d.hasAttribute('open') && first && first.localName === 'summary' && first.getAttribute('title') === QUOTE_TITLE;
    });
  }

  /** HTML limpo (cleanHtml ok) → { html, remote, deceptive, collapsed }. */
  function collapseQuotes(clean) {
    const keep = { html: clean.html, remote: clean.remote, deceptive: clean.deceptive, collapsed: false };
    if (!QUOTE_HINT.test(clean.html)) return keep;
    const doc = new DOMParser().parseFromString(clean.html, 'text/html');
    if (!doc.body) return keep;
    let stripped = 0;
    for (const node of doc.querySelectorAll('[data-p-quote]')) {
      node.removeAttribute('data-p-quote');
      stripped++;
    }
    const found = findQuote(doc);
    if (!found && !stripped) return keep;
    if (found) {
      const details = quoteWrapper(doc);
      found.parent.insertBefore(details, found.start);
      while (details.nextSibling) details.append(details.nextSibling);
    }
    const html = serialize(doc);
    const again = cleanOnce(html);
    if (again.removed !== 0 || !wrappersOk(html, found ? 1 : 0)) return keep;
    return { html, remote: again.remote, deceptive: again.deceptive, collapsed: !!found };
  }

  // ---------- texto puro ----------

  // Texto maior que isso vai só escapado, sem procurar links, com o aviso "Mensagem grande" na tela (o leitor lê
  // `large`); linha maior que LONG_LINE (base64 colado, texto sem quebra) também vai sem links
  const LARGE_TEXT = 512 * 1024;
  const LONG_LINE = 8 * 1024;
  // Tudo linear: os links só começam num prefixo fixo e vão até o fim da palavra; o endereço de e-mail só começa no
  // início de uma sequência de caracteres de endereço e tem no máximo 64 antes do @ — sem isso, uma palavra longa sem @
  // era relida do começo a cada posição (80 KB numa linha levavam 4 s). O caractere antes dessa sequência (ou o início
  // da linha), com os acentos e invisíveis depois dele, entra no match, no grupo 1, e fica fora do link: sem lookbehind,
  // cada posição custa um teste de classe só. Esse caractere nunca é acento nem invisível (nem os tailandeses e o
  // preenchimento do hangul, que são das duas classes): senão cada um deles recomeçava a leitura da sequência inteira
  // (8 KB de acentos tailandeses levavam 1 s). Se na primeira letra começa um http(s)://, www. ou mailto:, o link é o
  // da URL, como quando a busca começava nela.
  // O endereço aceita letras e dígitos de qualquer escrita (e os acentos combinantes depois deles): "joão@x.com" e
  // "éric@x.com" são o endereço inteiro (com o \w do ASCII o link ia para o@x.com e ric@x.com, e o editor abria para
  // outra pessoa). O começo olha através de acentos e caracteres invisíveis: "admin" + espaço de largura zero +
  // "evil@x.com" aparece como uma palavra só e fica sem link. Letras de escritas sem espaço entre as palavras (chinês,
  // japonês, coreano, tailandês…) e a pontuação de largura total separam como um espaço e não entram no endereço: em
  // "連絡先はjoao@x.comまで" o link é joao@x.com. Letras e dígitos latinos de largura total (ｊ, ｍ, １) não separam nem
  // entram no endereço: colados nele, deixam a palavra sem link ("ｊoao@x.com" ia para oao@x.com e "itau.coｍ.br" para
  // itau.co). O domínio continua só ASCII e vale inteiro ou nada: o fim dele não emenda em letra, dígito ou acento, nem
  // em ponto (ou um dos que parecem ponto: ․ ﹒ ．) seguido de um deles, nem do outro lado de um invisível. Sem isso o
  // motor recuava para um rótulo anterior, outro domínio: "empresa.com.br" + acento ia para empresa.com,
  // "joao@sub.exémplo.com" para joao@sub.ex e "seguranca-itau.com" + invisível + ".itau.com.br" (que aparece como um
  // endereço do itau.com.br) para seguranca-itau.com. Em texto só ASCII o fim guloso do domínio sempre passa nesse
  // teste, então a saída não muda. Flag v (classes com --) e sem i: com u ou v, o i casaria \w com ſ e K (kelvin).
  const NO_SPACE = String.raw`\p{sc=Hani}\p{sc=Hira}\p{sc=Kana}\p{sc=Bopo}\p{sc=Hang}\p{sc=Thai}\p{sc=Laoo}\p{sc=Khmr}\p{sc=Mymr}\u3000-\u303f\u3099-\u309c\u30fb\u30fc\uff00-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uffef`;
  const FULLWIDTH = String.raw`\uff10-\uff19\uff21-\uff3a\uff41-\uff5a`;
  const ADDR_CHARS = String.raw`\p{L}\p{Nd}_.%+\-`;
  // Invisíveis na tela: formatação, ignoráveis e os controles C0/C1 que não são espaço (backspace…)
  const INVISIBLE_CHARS = String.raw`\p{Cf}\p{Default_Ignorable_Code_Point}\x00-\x08\x0e-\x1f\x7f-\x9f`;
  const SEE_THROUGH = String.raw`\p{M}${INVISIBLE_CHARS}`;
  const JOINS = String.raw`[[\p{L}\p{Nd}\p{M}_\-]--[[[${NO_SPACE}]--[\p{M}]]${INVISIBLE_CHARS}]]`;
  // Abre uma direção forçada ou embutida (LRE, RLE, LRO, RLO, LRI, RLI, FSI): colada no fim do domínio, o que vem depois
  // aparece emendado nele ("contato@evil.com" + RLO + ",rb.moc.uati." aparece como contato@evil.com.itau.com.br,)
  const BIDI_OPEN = String.raw`[\u202a\u202b\u202d\u202e\u2066-\u2068]`;
  // O ponto e os que parecem ponto na tela (․ ﹒ ． ܁ ܂ ꘎ 𐩐) e os pontos ideográficos (。 ｡), que também fecham frase em
  // japonês e chinês: depois deles o domínio só continua se vier outro rótulo, um ponto (qualquer um deles) e uma letra
  // fora das escritas sem espaço ("x.com。itau.com.br", "x.com｡itau｡com"); em "info@example.jp。PDFを…", "。TEL.03…", "。Ver.2.0",
  // "。Mr.田中" e "。OK。" o link fica
  const NEAR_DOTS = String.raw`[\.\u2024\ufe52\uff0e\u0701\u0702\ua60e\u{10a50}]`;
  const IDEO_DOTS = String.raw`[\u3002\uff61]`;
  const DOTS = String.raw`[\.\u2024\ufe52\uff0e\u0701\u0702\ua60e\u{10a50}\u3002\uff61]`;
  const ALPHA = String.raw`[\p{L}--[${NO_SPACE}]]`;
  const URL_START = String.raw`(?:[Hh][Tt][Tt][Pp][Ss]?:\/\/|[Ww]{3}\.|[Mm][Aa][Ii][Ll][Tt][Oo]:)[^\s<>"'\x60]`;
  const LINK_RE = new RegExp(
    String.raw`\b(?:[Hh][Tt][Tt][Pp][Ss]?:\/\/|[Ww]{3}\.)[^\s<>"'\x60]+|\b[Mm][Aa][Ii][Ll][Tt][Oo]:[^\s<>"'\x60]+` +
      String.raw`|((?:^|[[^${ADDR_CHARS}${SEE_THROUGH}][[${NO_SPACE}]--[${SEE_THROUGH}]]])[${SEE_THROUGH}]*)(?=[[${ADDR_CHARS}]--[${NO_SPACE}${FULLWIDTH}]])(?!${URL_START})` +
      String.raw`([[${ADDR_CHARS}\p{M}]--[[[${NO_SPACE}]--[\p{M}]]${INVISIBLE_CHARS}${FULLWIDTH}]]{1,64}@[\w\-]+(?:\.[\w\-]+)+)` +
      String.raw`(?![${INVISIBLE_CHARS}]*(?:${JOINS}|${BIDI_OPEN}|${NEAR_DOTS}[${INVISIBLE_CHARS}]*(?:${JOINS}|${BIDI_OPEN})|${IDEO_DOTS}[${INVISIBLE_CHARS}]*(?:${BIDI_OPEN}|${JOINS}+[${INVISIBLE_CHARS}]*(?:${BIDI_OPEN}|${DOTS}[\p{M}${INVISIBLE_CHARS}]*(?:${BIDI_OPEN}|${ALPHA})))))`,
    'gv',
  );
  const TRAILING = new Set(['.', ',', ';', ':', '!', '?', ')', ']', '}', "'", '"', '»', '\u201d', '\u2019', '\u203a']);
  const QUOTED = /^\s*>/;

  // Citação no fim do texto puro (1.6.0): a atribuição ("Em … escreveu:", também em duas linhas, ou "-----Original
  // Message-----") e 3 ou mais linhas ">" até o fim, com algo antes. → a linha onde a parte recolhida começa, ou -1.
  const TEXT_ATTRIBUTION = /^\s*(?:Em|On|El|Le|Am)\s.{0,400}?(?:escreveu|wrote|escribió|a écrit|schrieb)\s*:\s*$/i;
  const TEXT_ATTRIBUTION_START = /^\s*(?:Em|On|El|Le|Am)\s/;
  const TEXT_ATTRIBUTION_END = /^.{0,400}?(?:escreveu|wrote|escribió|a écrit|schrieb)\s*:\s*$/i;
  const TEXT_ORIGINAL = /^\s*-{2,}\s*(?:Original Message|Mensagem original|Mensaje original|Message d'origine|Ursprüngliche Nachricht)\s*-{2,}\s*$/i;
  function textQuoteStart(lines) {
    let end = lines.length;
    while (end > 0 && !lines[end - 1].trim()) end--;
    let first = end;
    while (first > 0 && QUOTED.test(lines[first - 1])) first--;
    if (end - first < 3) return -1;
    let at = first;
    while (at > 0 && !lines[at - 1].trim()) at--;
    if (at === 0) return -1;
    const one = lines[at - 1];
    let start = -1;
    if (one.length <= 500 && (TEXT_ATTRIBUTION.test(one) || TEXT_ORIGINAL.test(one))) start = at - 1;
    else if (at >= 2 && one.length <= 500 && lines[at - 2].length <= 500 && TEXT_ATTRIBUTION_END.test(one) && TEXT_ATTRIBUTION_START.test(lines[at - 2])) start = at - 2;
    if (start < 0) return -1;
    for (let i = 0; i < start; i++) if (lines[i].trim()) return start;
    return -1;
  }

  /**
   * Texto puro → <pre> escapado (DOM inerte), com links clicáveis e linhas citadas (">") apagadas. Link enganoso (host
   * que a tela mostra diferente do real, usuário na URL) entra em `deceptive` (ver deceptiveShown).
   */
  function textToHtml(text, deceptive, info = null) {
    const doc = document.implementation.createHTMLDocument('');
    const pre = doc.createElement('pre');
    // Controles (fora tabulação e quebra de linha) viram espaço: vários têm largura zero na tela, e o endereço seguido de
    // um deles parecia emendado no que vinha depois ("contato@evil.com" + FF + ".itau.com.br")
    const lines = String(text || '').replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, ' ').split('\n');
    // Citação do fim (1.6.0): as linhas dela vão para outro <pre>, dentro do <details data-p-quote> fechado; os links
    // dela passam pelo mesmo laço (o aviso de link enganoso continua valendo)
    const cut = info ? textQuoteStart(lines) : -1;
    const quote = cut >= 0 ? doc.createElement('pre') : null;
    lines.forEach((original, index) => {
      const box = quote && index >= cut ? quote : pre;
      // Linha com link perde os controles de direção (stripBidi); sem link fica como veio (árabe e hebraico usam
      // RLE…PDF). Cada linha é um parágrafo para a direção do texto: o que uma abre não passa para a seguinte.
      const bare = stripBidi(original);
      const matches = bare.length > LONG_LINE ? [] : [...bare.matchAll(LINK_RE)];
      const line = matches.length ? bare : original;
      const target = QUOTED.test(line) ? box.appendChild(doc.createElement('span')) : box;
      if (target !== box) target.className = 'q';
      let last = 0;
      for (const match of matches) {
        // E-mail: o que vem antes do endereço (grupo 1) fica fora do link
        const found = match[2] ?? match[0];
        const start = match.index + (match[2] === undefined ? 0 : match[1].length);
        // Pontuação do fim ("veja https://x.com/a." ou "(https://x.com)") fica fora do link, caractere a caractere
        let end = found.length;
        while (end > 0 && TRAILING.has(found[end - 1])) end--;
        const raw = found.slice(0, end);
        if (!raw) continue;
        const href = /^www\./i.test(raw) ? `https://${raw}` : /^(https?|mailto):/i.test(raw) ? raw : `mailto:${raw}`;
        const url = linkUrl(href);
        if (!url) continue;
        target.append(line.slice(last, start));
        const a = doc.createElement('a');
        a.setAttribute('href', url.href);
        a.setAttribute('target', '_blank');
        a.setAttribute('rel', 'noopener noreferrer');
        a.setAttribute('title', url.protocol === 'mailto:' ? url.href.slice(7) : url.href);
        a.textContent = raw;
        target.append(a);
        const shown = deceptiveShown([raw], url);
        if (shown) for (const key of linkKeys(url)) deceptive.set(key, { shown, host: url.hostname, url: url.href });
        last = start + raw.length;
      }
      target.append(line.slice(last));
      if (index < lines.length - 1 && index !== cut - 1) box.append('\n');
    });
    if (!quote) return pre.outerHTML;
    const details = quoteWrapper(doc);
    details.append(quote);
    info.collapsed = true;
    return pre.outerHTML + details.outerHTML;
  }

  const escapeText = (value) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  /**
   * Texto grande → <pre> só escapado, sem links, montado como string (rápido com vários MB; o DOM com um nó por linha
   * não é). O "\n" logo depois de <pre> é engolido pelo parser: assim uma linha vazia no começo do texto não some.
   */
  function plainToHtml(text) {
    const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
    for (let i = 0; i < lines.length; i++) {
      const line = escapeText(lines[i]);
      lines[i] = QUOTED.test(lines[i]) ? `<span class="q">${line}</span>` : line;
    }
    return `<pre>\n${lines.join('\n')}</pre>`;
  }

  /** Corpo em texto puro: com links até LARGE_TEXT; acima, só escapado e marcado `large` (a tela avisa). */
  function textBody(text) {
    const value = String(text || '');
    if (value.length > LARGE_TEXT) return { kind: 'text', body: plainToHtml(value), remote: 0, deceptive: new Map(), large: true, collapsed: false };
    const deceptive = new Map();
    const info = { collapsed: false };
    const body = textToHtml(value, deceptive, info);
    return { kind: 'text', body, remote: 0, deceptive, collapsed: info.collapsed };
  }

  // ---------- documento do iframe ----------

  const escapeAttr = (value) => String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  const HTML_BASE = [
    ':root{color-scheme:light}',
    'html{background:#fff}',
    'body{margin:0;padding:20px 24px;color:#1f2328;background:#fff;font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;overflow-wrap:break-word}',
    'img{max-width:100%;height:auto}',
    'pre{white-space:pre-wrap}',
    'blockquote[type=cite]{margin:0 0 0 .8ex;padding-left:1ex;border-left:2px solid #c8ccd0}',
    // Link com letra latina (ou de outra escrita da esquerda para a direita, ou dígito) é uma ilha da esquerda para a
    // direita: dir, <bdi> e direction/unicode-bidi do e-mail não reordenam os pedaços dele (o texto na tela fica na ordem
    // que o aviso de link enganoso lê). data-p-ltr é posto pelo cleanLinks.
    'a[data-p-ltr]{direction:ltr!important;unicode-bidi:isolate!important}a[data-p-ltr] *{direction:ltr!important;unicode-bidi:normal!important}',
    // Citação recolhida (1.6.0): o "•••" que abre o <details data-p-quote> (só o nosso tem a marca)
    'details[data-p-quote]{display:block!important;margin:10px 0 0!important}',
    'details[data-p-quote]>summary{display:inline-block!important;list-style:none!important;cursor:pointer!important;margin:0 0 6px!important;padding:0 9px!important;border:1px solid #c8ccd0!important;border-radius:9px!important;background:#fff!important;color:#1f2328!important;font:700 11px/17px -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif!important;letter-spacing:1px!important;opacity:1!important;visibility:visible!important}',
    'details[data-p-quote]>summary::-webkit-details-marker{display:none!important}',
    // As mesmas, numa camada declarada antes de qualquer CSS do e-mail: !important de camada vence !important fora dela
    // (e de camadas declaradas depois), seja qual for a especificidade — o e-mail não esconde o "•••", não escreve nele
    // (::before/::after) nem abre o recolhido (::details-content)
    '@layer p-quote{',
    'details[data-p-quote]{display:block!important;margin:10px 0 0!important;position:static!important;visibility:visible!important;opacity:1!important;transform:none!important;filter:none!important;clip-path:none!important;mask:none!important;content-visibility:visible!important}',
    'details[data-p-quote]>summary{display:inline-block!important;position:static!important;float:none!important;list-style:none!important;cursor:pointer!important;pointer-events:auto!important;margin:0 0 6px!important;padding:0 9px!important;width:auto!important;height:auto!important;min-width:0!important;min-height:0!important;max-width:none!important;max-height:none!important;overflow:visible!important;border:1px solid #c8ccd0!important;border-radius:9px!important;background:#fff!important;color:#1f2328!important;font:700 11px/17px -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif!important;letter-spacing:1px!important;text-indent:0!important;text-shadow:none!important;opacity:1!important;visibility:visible!important;transform:none!important;filter:none!important;clip-path:none!important;mask:none!important;content-visibility:visible!important}',
    'details[data-p-quote]>summary::before,details[data-p-quote]>summary::after{content:none!important;display:none!important}',
    'details[data-p-quote]>summary::-webkit-details-marker{display:none!important}',
    'details[data-p-quote]:not([open])::details-content{display:block!important;content-visibility:hidden!important}',
    '}',
  ].join('');
  const textBase = (theme) => [
    `:root{color-scheme:${theme.scheme}}`,
    `html,body{background:${theme.bg}}`,
    `body{margin:0;padding:20px 24px;color:${theme.text};font:14px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}`,
    'pre{margin:0;white-space:pre-wrap;overflow-wrap:anywhere;font:inherit}',
    `a{color:${theme.link};unicode-bidi:isolate;direction:ltr}`,
    `.q{color:${theme.quote}}`,
    'details[data-p-quote]{display:block;margin:10px 0 0}',
    `details[data-p-quote]>summary{display:inline-block;list-style:none;cursor:pointer;margin:0 0 6px;padding:0 9px;border:1px solid ${theme.quote};border-radius:9px;color:${theme.quote};font:700 11px/17px -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;letter-spacing:1px}`,
    'details[data-p-quote]>summary::-webkit-details-marker{display:none}',
  ].join('');

  /**
   * Monta o srcdoc. content = resultado do prepare(); images = CSP liberando imagens remotas; theme = cores do texto
   * puro (lidas das variáveis da tela; o HTML do e-mail sempre em fundo branco, como o remetente desenhou).
   */
  function srcdoc(content, images, theme) {
    const csp = cspFor(images);
    const head = `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${escapeAttr(csp)}">`
      + '<meta http-equiv="x-dns-prefetch-control" content="off"><meta name="referrer" content="no-referrer"><base target="_blank">';
    if (content.kind === 'text') {
      return { csp, html: `<!doctype html><html><head>${head}<style>${textBase(theme)}</style></head><body>${content.body}</body></html>` };
    }
    // O documento limpo começa com <!doctype html><html><head>: nossos metas entram antes de qualquer coisa do e-mail
    const html = content.html.replace(/^<!doctype html><html><head>/, `<!doctype html><html><head>${head}<style>${HTML_BASE}</style>`);
    return { csp, html };
  }

  /**
   * Prepara o corpo de uma mensagem: { kind: 'html'|'text', html|body, remote, deceptive: Map, fallback, large,
   * collapsed }. large = texto puro acima de LARGE_TEXT, escapado e sem links (só no caminho do texto; o HTML não muda).
   * collapsed = a citação do fim foi recolhida num <details data-p-quote> (1.6.0).
   */
  function prepare(message) {
    if (message && typeof message.html === 'string' && message.html.trim()) {
      const clean = cleanHtml(message.html);
      if (clean.ok && !(clean.empty && message.text && message.text.trim())) {
        const quoted = collapseQuotes(clean);
        return { kind: 'html', html: quoted.html, remote: quoted.remote, deceptive: quoted.deceptive, collapsed: quoted.collapsed };
      }
      return { ...textBody(message.text), fallback: !clean.ok };
    }
    return textBody(message ? message.text : '');
  }

  /** O link clicado (URL vinda do main) é um dos enganosos desta mensagem? */
  function findDeceptive(content, rawUrl) {
    if (!content || !content.deceptive.size) return null;
    const url = httpUrl(rawUrl);
    if (!url) return null;
    for (const key of linkKeys(url)) if (content.deceptive.has(key)) return content.deceptive.get(key);
    return null;
  }

  return { SANDBOX, LARGE_TEXT, cspFor, prepare, srcdoc, findDeceptive, cleanHtml, cleanCssText, textHost, sameSite };
})();
