'use strict';
// Constantes compartilhadas pelo processo principal.
module.exports = {
  APP_NAME: 'Palette',
  APP_ID: 'br.com.vincii.palette.desktop', // trocado em 25/10/2026: o id antigo ficou recusado pelo usernoted do macOS (ver AGENTS.md)
  BG: '#050505',
  /** Largura da barra lateral de contas (a conta ativa ocupa o resto da janela). */
  RAIL_WIDTH: 72,
  /** Moldura em volta da conta ativa: margem até a barra/bordas da janela e raio dos cantos da view. */
  FRAME_MARGIN: 12,
  FRAME_RADIUS: 14,
  WA_URL: 'https://web.whatsapp.com/',
  WA_ORIGIN: 'https://web.whatsapp.com',
  /**
   * Serviços de conta: o cliente web oficial (e, desde a 1.5.0, o cliente de e-mail próprio). A partition de cada conta é persist:<partition>-<id>: "wa" é o das
   * contas criadas antes do Telegram e não pode mudar (trocar apagaria as sessões vinculadas). No Telegram vale o Web K
   * (/k/): ligação com botões estáveis e notificação pela página; o Web A manda as de mensagem pelo service worker, que
   * o Electron não mostra (ver AGENTS.md).
   */
  SERVICES: {
    whatsapp: { name: 'WhatsApp', url: 'https://web.whatsapp.com/', origins: ['https://web.whatsapp.com'], partition: 'wa' },
    telegram: { name: 'Telegram', url: 'https://web.telegram.org/k/', origins: ['https://web.telegram.org'], partition: 'tg' },
    // Outlook (desde a 1.4.0): outlook.office.com/mail/ serve conta pessoal e de trabalho (redireciona para
    // outlook.cloud.microsoft e o login unificado; conta pessoal pode assentar em outlook.live.com). authHosts = login
    // da Microsoft; com loginFlow, enquanto a página está fora do Outlook (entrando), o frame principal pode ir ao
    // servidor de login da empresa (ADFS, Okta…). O prefixo "ol" também nunca muda.
    outlook: {
      name: 'Outlook',
      url: 'https://outlook.office.com/mail/',
      origins: ['https://outlook.office.com', 'https://outlook.cloud.microsoft', 'https://outlook.live.com', 'https://outlook.office365.com'],
      authHosts: ['login.microsoftonline.com', 'login.live.com', 'login.microsoft.com', 'account.live.com', 'account.microsoft.com', 'signup.live.com', 'go.microsoft.com', 'www.microsoft.com', 'device.login.microsoftonline.com', 'autologon.microsoftazuread-sso.com'],
      // Só destes (o login de verdade) começa um salto para o servidor de login da empresa (ADFS/Okta/Duo…)
      loginCoreHosts: ['login.microsoftonline.com', 'login.live.com', 'login.microsoft.com', 'device.login.microsoftonline.com', 'autologon.microsoftazuread-sso.com'],
      loginFlow: true,
      partition: 'ol',
    },
    // E-mail (desde a 1.5.0): cliente IMAP/SMTP próprio do Palette, não um site. A view carrega a tela local
    // src/renderer/mail/ (homeUrlOf em accounts.js), sem origem remota; o motor roda num utilityProcess
    // (src/mail/worker.js). O prefixo "ml" também nunca muda.
    mail: { name: 'E-mail', url: null, origins: [], partition: 'ml', local: true },
  },
  /** Chave de serviço válida (própria do objeto: 'constructor', '__proto__'… não contam). */
  isService: (key) => typeof key === 'string' && Object.hasOwn(module.exports.SERVICES, key),
  /** Cores de conta: a paleta de acentos da identidade Vincii. */
  ACCOUNT_COLORS: ['#00C9B1', '#5EB0FF', '#B48CFF', '#FF7AA8', '#FF9F5A', '#FFC24B', '#FF6B6B', '#C9D1D9'],
  // Só português: com pt-BR e en-US juntos (padrão até a 1.6.0) o Hunspell do Windows/Linux mistura as sugestões e a
  // primeira costuma ser inglesa ("nao" → "nap", "não"…; "voce" → "cove", "você"…). Outros idiomas em Configurações.
  DEFAULT_SPELL_LANGUAGES: ['pt-BR'],
  SPELL_LANGUAGE_OPTIONS: ['pt-BR', 'pt-PT', 'en-US', 'en-GB', 'es', 'fr', 'de', 'it'],
  MAX_NAME_LENGTH: 32,
  /** Avatar da conta: iniciais (padrão), ícone do conjunto, imagem escolhida ou foto do perfil (lida da própria conta). */
  AVATAR_KINDS: ['initials', 'icon', 'image', 'photo'],
  ACCOUNT_ICON_KEYS: ['briefcase', 'home', 'headset', 'cart', 'star', 'heart', 'phone', 'building', 'bell', 'users', 'globe', 'bolt', 'coffee', 'wrench', 'truck', 'shield'],
  /** Tamanho máximo (chars) de uma imagem/foto em data URL guardada na conta (128px PNG ≈ 30 KB). */
  MAX_IMAGE_DATA_URL: 200000,
};
