'use strict';
// Conversas da lista de e-mail (1.6.0): agrupa os resumos que a tela já carregou, sem pedir nada ao servidor. É uma
// visão sobre a lista plana: a paginação continua por mensagem (cursor = UID) e uma conversa que atravessa páginas
// junta as partes quando a página seguinte chega (a chave é a UID mais nova, que não muda).
// Regras (as do Gmail, mais restritas):
//  - O id de conversa do servidor (X-GM-THRID do Gmail, THREADID do RFC 8474) manda: o mesmo id junta, ids diferentes
//    nunca se juntam por cabeçalho.
//  - Sem ele, Message-ID/In-Reply-To/References, mas só entre mensagens de assunto igual (sem Re:/Enc:…): References
//    forjado ("Re: oi" apontando para o e-mail do banco) não junta conversas diferentes. Assunto vazio (ou só "Re:") só
//    junta com outro vazio, ou quando é a resposta direta (In-Reply-To) a uma mensagem cujo remetente, destinatários ou
//    cópias incluem quem respondeu (ou a própria conta) — senão o golpe sem assunto entraria em qualquer conversa.
//    Duas respostas ao mesmo e-mail que não está na pasta (o Outlook só põe o In-Reply-To) também ficam juntas.
//  - Só pelo assunto, nunca "Re: oi": a resposta sem nenhum cabeçalho de conversa, com assunto de 5+ letras que não é
//    genérico, um endereço em comum (fora o da própria conta), até 30 dias de distância e cada uma "conhece" a outra: o
//    De de cada uma é a conta ou está entre De/Para/Cc da outra (um e-mail de fora com o endereço verdadeiro em Cc não
//    entra). O preço: sem cabeçalhos, quem estava em Cc e responde só para a conta, a mesma pessoa por outro endereço e
//    a resposta de uma lista de discussão ficam em linhas separadas (com In-Reply-To ou id do servidor, juntam).
//  - Rascunho fica sozinho; a tela não agrupa Spam nem Rascunhos.
// Puro (sem DOM): o scripts/mail-test/threads-test.js roda num vm.
const MailThreads = (() => {
  const DAY = 24 * 60 * 60 * 1000;
  const FALLBACK_DAYS = 30;
  const FALLBACK_MIN = 5;
  const FALLBACK_PEERS = 30; // comparações por mensagem no grupo do mesmo assunto (custo limitado)
  const REFS_MAX = 10;
  const ID_RE = /^<[\x21-\x3b\x3d\x3f-\x7e]{1,250}>$/;
  const THREAD_RE = /^[0-9A-Za-z_-]{1,64}$/;
  // Assuntos que muita gente usa para coisas diferentes: nunca juntam só pelo assunto
  const GENERIC = new Set([
    'teste', 'test', 'testing', 'oi', 'olá', 'ola', 'oie', 'hi', 'hello', 'hey', 'bom dia', 'boa tarde', 'boa noite',
    'obrigado', 'obrigada', 'obrigado!', 'obrigada!', 'grato', 'grata', 'thanks', 'thank you', 'ok', 'okay', 'certo',
    '(sem assunto)', 'sem assunto', '(no subject)', 'no subject', 'assunto', 'subject', 'dúvida', 'duvida', 'dúvidas',
    'duvidas', 'contato', 'contact', 'informação', 'informações', 'informacao', 'informacoes', 'info', 'pedido',
    'urgente', 'importante', 'documentos', 'documento', 'arquivo', 'arquivos', 'anexo', 'anexos', 'foto', 'fotos',
    'segue', 'segue anexo', 'segue em anexo', 'enviando', 'reunião', 'reuniao', 'meeting', 'confirmação',
    'confirmacao', 'retorno', 'feedback', 'aviso', 'lembrete', 'reminder', 'update', 'atualização', 'atualizacao',
    'proposta', 'orçamento', 'orcamento', 'nota fiscal', 'boleto', 'fatura', 'invoice', 'currículo', 'curriculo',
  ]);

  const idOf = (value) => (typeof value === 'string' && ID_RE.test(value) ? value : null);
  const threadOf = (value) => (typeof value === 'string' && THREAD_RE.test(value) ? value : null);
  const keyOf = (value) => (typeof value === 'string' ? value.slice(0, 200) : '');
  /** O assunto (já sem Re:/Enc:) é genérico demais para juntar só por ele? */
  function generic(subjectKey) {
    const key = keyOf(subjectKey).trim();
    return key.length < FALLBACK_MIN || GENERIC.has(key) || !/\p{L}/u.test(key);
  }
  const lower = (value) => (typeof value === 'string' ? value.trim().toLowerCase() : '');
  function addressesOf(m, self) {
    const out = new Set();
    const add = (a) => {
      const address = a && lower(a.address);
      if (address && !self.has(address)) out.add(address);
    };
    add(m.from);
    for (const list of [m.to, m.cc]) if (Array.isArray(list)) list.slice(0, 50).forEach(add);
    return out;
  }
  const timeOf = (m) => {
    const t = Date.parse(m && m.date);
    return Number.isFinite(t) ? t : null;
  };

  /**
   * messages = resumos na ordem da tela (a mais nova primeiro); opts.self = endereços da própria conta (não contam como
   * "endereço em comum"). Devolve as conversas na ordem da tela (a posição da mensagem mais nova de cada uma):
   * [{ key: UID mais nova, members: [resumos na ordem da tela] }].
   */
  function group(messages, opts = {}) {
    const list = (Array.isArray(messages) ? messages : []).filter((m) => m && Number.isInteger(m.uid));
    const n = list.length;
    const self = new Set((Array.isArray(opts.self) ? opts.self : [opts.self]).map(lower).filter(Boolean));
    const parent = new Int32Array(n);
    for (let i = 0; i < n; i++) parent[i] = i;
    const subj = list.map((m) => (m.draft ? '' : keyOf(m.subjectKey)));
    const tid = list.map((m) => (m.draft ? null : threadOf(m.threadId)));
    const find = (i) => {
      while (parent[i] !== i) {
        parent[i] = parent[parent[i]];
        i = parent[i];
      }
      return i;
    };
    // force = id de conversa do servidor; direct = resposta direta de quem participa (assunto vazio pode juntar)
    const union = (a, b, force, direct = false) => {
      let ra = find(a);
      let rb = find(b);
      if (ra === rb) return true;
      if (!force) {
        if (tid[ra] && tid[rb] && tid[ra] !== tid[rb]) return false;
        if (subj[ra] && subj[rb] && subj[ra] !== subj[rb]) return false;
        if (!subj[ra] !== !subj[rb] && !direct) return false;
      }
      if (rb < ra) [ra, rb] = [rb, ra];
      parent[rb] = ra;
      subj[ra] = subj[ra] || subj[rb];
      tid[ra] = tid[ra] || tid[rb];
      return true;
    };

    // 1. Id de conversa do servidor
    const byThread = new Map();
    list.forEach((m, i) => {
      if (m.draft || !tid[i]) return;
      if (byThread.has(tid[i])) union(byThread.get(tid[i]), i, true);
      else byThread.set(tid[i], i);
    });

    // 2. Cabeçalhos: a mensagem com aquele Message-ID e as que citam o mesmo id (irmãs)
    const byId = new Map();
    list.forEach((m, i) => {
      const id = !m.draft && idOf(m.messageId);
      if (!id) return;
      if (!byId.has(id)) byId.set(id, []);
      byId.get(id).push(i);
    });
    const refsOf = (m) => {
      const out = [];
      for (const r of [m.inReplyTo, ...(Array.isArray(m.references) ? m.references.slice(-REFS_MAX) : [])]) {
        const id = idOf(r);
        if (id && id !== m.messageId && !out.includes(id)) out.push(id);
      }
      return out.slice(0, REFS_MAX + 1);
    };
    const cited = new Map();
    // m responde direto a other (In-Reply-To) e quem respondeu estava na mensagem (ou é a própria conta)?
    const directReply = (m, other, ref) => {
      if (ref !== idOf(m.inReplyTo)) return false;
      const from = m.from && lower(m.from.address);
      if (!from) return false;
      if (self.has(from)) return true;
      const people = [other.from, ...(Array.isArray(other.to) ? other.to.slice(0, 50) : []), ...(Array.isArray(other.cc) ? other.cc.slice(0, 50) : [])];
      return people.some((a) => a && lower(a.address) === from);
    };
    list.forEach((m, i) => {
      if (m.draft) return;
      for (const ref of refsOf(m)) {
        for (const j of byId.get(ref) || []) union(i, j, false, directReply(m, list[j], ref));
        if (!cited.has(ref)) cited.set(ref, []);
        cited.get(ref).push(i);
      }
    });
    // Mesma mensagem duas vezes na pasta (cópia) e irmãs que citam o mesmo e-mail
    // (cada uma entra no primeiro grupo compatível já visto: assuntos diferentes formam grupos diferentes)
    for (const same of [...byId.values(), ...cited.values()]) {
      const heads = [];
      for (const i of same) {
        if (!heads.some((h) => union(h, i, false)) && heads.length < 10) heads.push(i);
      }
    }

    // 3. Só pelo assunto (resposta sem cabeçalho de conversa). Além do endereço em comum (fora o da conta), quem mandou
    // cada uma tem de estar na outra (ou ser a própria conta): Para/Cc são escolhidos por quem manda, e um e-mail de
    // fora com "RE: <assunto>" e o endereço verdadeiro em Cc entrava na conversa (e Spam/apagar levavam as verdadeiras)
    const knows = (x, y) => {
      const from = x.from && lower(x.from.address);
      return !!from && (self.has(from) || addressesOf(y, self).has(from));
    };
    const bySubject = new Map();
    list.forEach((m, i) => {
      if (m.draft || !subj[i] || generic(subj[i])) return;
      if (!bySubject.has(subj[i])) bySubject.set(subj[i], []);
      bySubject.get(subj[i]).push(i);
    });
    for (const same of bySubject.values()) {
      if (same.length < 2) continue;
      const pos = new Map(same.map((i, k) => [i, k]));
      for (const i of same) {
        const m = list[i];
        if (!m.reply || m.inReplyTo || (Array.isArray(m.references) && m.references.length)) continue;
        const mine = addressesOf(m, self);
        const t = timeOf(m);
        if (!mine.size || t === null) continue;
        // As mais próximas na lista primeiro (a lista vem por data), no máximo FALLBACK_PEERS
        const at = pos.get(i);
        const peers = [];
        for (let d = 1; peers.length < FALLBACK_PEERS && (at - d >= 0 || at + d < same.length); d++) {
          if (at - d >= 0) peers.push(same[at - d]);
          if (at + d < same.length) peers.push(same[at + d]);
        }
        for (const j of peers) {
          const other = list[j];
          const tj = timeOf(other);
          if (tj === null || Math.abs(tj - t) > FALLBACK_DAYS * DAY) continue;
          if ([...addressesOf(other, self)].some((a) => mine.has(a)) && knows(m, other) && knows(other, m)) union(i, j, false);
        }
      }
    }

    // Conversas na ordem da tela
    const groups = new Map();
    const out = [];
    list.forEach((m, i) => {
      const root = find(i);
      let g = groups.get(root);
      if (!g) {
        g = { key: m.uid, members: [] };
        groups.set(root, g);
        out.push(g);
      }
      g.members.push(m);
      if (m.uid > g.key) g.key = m.uid;
    });
    return out;
  }

  return { group, generic, ID_RE, THREAD_RE };
})();
