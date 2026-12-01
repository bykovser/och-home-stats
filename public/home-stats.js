// OpenChamber new-session widget: cost, activity heatmap and LLM timings.
// Injected into the app shell, renders only on the empty/new-session screen.
// Data comes from the local home-stats service (127.0.0.1:47821).
(function () {
  'use strict';
  if (window.__ochHomeStatsLoaded) return;
  window.__ochHomeStatsLoaded = true;

  const ENDPOINT = window.__OCH_HOME_STATS_ENDPOINT__ || '/home-stats-data.json';
  const REFRESH_MS = 60_000;
  const HOST_ID = 'och-home-stats-host';
  const TITLE_RE = /^(What are we working on|What's next for|What are we building|Bug or idea|Where do we start|Still up|The night shift|Everyone's asleep|Quiet hours|What are we summoning|Which bugs are haunting|One more thing)/i;

  let host = null;
  let shadow = null;
  let data = null;
  let fetchedAt = 0;
  let loadedPayload = '';
  let loading = false;
  let timer = null;
  let layoutRoot = null;
  let composerWrap = null;

  const HOME_SETTINGS_KEY = 'och-home-stats-settings-v1';
  const TURN_SETTINGS_KEY = 'och-turn-stats-settings-v2';
  const HOME_DEFAULTS = { cost: true, allTime: true, timings: true, activity: true, balance: true, currency: 'USD', minHeight: 0 };
  // Symbols only needed when Intl has no narrow symbol for the code.
  const CURRENCY_SYMBOLS = {
    USD: '$', EUR: '€', GBP: '£', RUB: '₽', JPY: '¥', CNY: '¥', KZT: '₸', UAH: '₴',
    BYN: 'Br', TRY: '₺', GEL: '₾', AMD: '֏', AZN: '₼', ILS: '₪', AED: 'AED', INR: '₹',
    KRW: '₩', SGD: 'S$', CHF: 'CHF', PLN: 'zł', CZK: 'Kč', SEK: 'kr', NOK: 'kr',
    DKK: 'kr', HUF: 'Ft', RON: 'lei', BGN: 'лв', BRL: 'R$', CAD: 'C$', AUD: 'A$',
    NZD: 'NZ$', ZAR: 'R', MXN: 'MX$', THB: '฿', VND: '₫', IDR: 'Rp', MYR: 'RM',
    PHP: '₱', UZS: "so'm", KGS: 'som',
  };
  // Curated: the usual suspects first, the rest only if the API returns them.
  const CURRENCY_CHOICES = [
    'USD', 'EUR', 'RUB', 'GBP', 'CNY', 'JPY', 'KZT', 'UAH', 'BYN', 'TRY',
    'GEL', 'AMD', 'AZN', 'UZS', 'KGS', 'ILS', 'AED', 'INR', 'KRW', 'SGD',
    'CHF', 'PLN', 'CZK', 'SEK', 'NOK', 'DKK', 'HUF', 'RON', 'BGN', 'BRL',
    'CAD', 'AUD', 'NZD', 'ZAR', 'MXN', 'THB', 'VND', 'IDR', 'MYR', 'PHP',
  ];

  const TURN_DEFAULTS = {
    show: {
      duration: true,
      tokens: true,
      words: true,
      steps: true,
      thinking: true,
      compactions: true,
      tools: true,
      code: true,
      web: true,
      memory: true,
      images: true,
      searches: true,
      created: true,
      diff: true,
      read: true,
      failed: true,
    },
    font: 15,
    timeFont: 17,
    icon: 16,
  };
  let homeSettings = loadHomeSettings();
  let settingsOpen = false;

  function loadHomeSettings() {
    try {
      const raw = JSON.parse(localStorage.getItem(HOME_SETTINGS_KEY) || 'null');
      return { ...HOME_DEFAULTS, ...(raw && typeof raw === 'object' ? raw : {}) };
    } catch {
      return { ...HOME_DEFAULTS };
    }
  }

  function saveHomeSettings() {
    try {
      localStorage.setItem(HOME_SETTINGS_KEY, JSON.stringify(homeSettings));
    } catch {
      // Local storage can be unavailable; the panel still works for this page.
    }
  }

  const LAYOUT_STYLE_ID = 'och-home-stats-layout';
  const LAYOUT_CSS = `
    [data-och-home-stats-draft="true"] > #${HOST_ID} { flex: 0 0 auto; margin: 18px auto 0; }
    [data-och-home-stats-draft="true"] .och-home-stats-composer {
      align-items: flex-end !important;
      justify-content: center !important;
      padding-bottom: 16px !important;
    }
    [data-och-home-stats-draft="true"] > form[data-prompt-history-search-owner="true"] {
      margin-top: auto !important;
    }
    [data-och-home-stats-draft="true"] form[data-prompt-history-search-owner="true"] > .chat-input-column.mb-7.text-center {
      display: none !important;
    }
    [data-och-home-stats-draft="true"] form[data-prompt-history-search-owner="true"] > .chat-input-column.relative.overflow-visible > div:first-child:not([data-dictation-host]) {
      display: none !important;
    }
  `;

  const fmtUsd = (n) => {
    if (!Number.isFinite(n)) return '—';
    if (n === 0) return '$0.00';
    if (n >= 100) return '$' + n.toFixed(0);
    if (n >= 1) return '$' + n.toFixed(2);
    if (n >= 0.01) return '$' + n.toFixed(3);
    return '$' + n.toFixed(4);
  };

  // Costs are stored in USD. The collector bakes daily rates into the data
  // file, so the widget only multiplies and formats.
  function fxRate(code) {
    if (!code || code === 'USD') return 1;
    const rates = data && data.fx && data.fx.rates;
    const rate = rates && Number(rates[code]);
    return Number.isFinite(rate) && rate > 0 ? rate : null;
  }

  function moneyDigits(value) {
    const abs = Math.abs(value);
    if (abs >= 100) return 0;
    if (abs >= 1) return 2;
    if (abs >= 0.01) return 3;
    return 4;
  }

  function formatMoney(value, code) {
    const digits = moneyDigits(value);
    try {
      return new Intl.NumberFormat('en-US', {
        style: 'currency',
        currency: code,
        currencyDisplay: 'narrowSymbol',
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
      }).format(value);
    } catch {
      const symbol = CURRENCY_SYMBOLS[code] || code + ' ';
      return `${symbol}${value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
    }
  }

  const fmtMoney = (n) => {
    if (!Number.isFinite(n)) return '—';
    const code = (homeSettings.currency || 'USD').toUpperCase();
    const rate = fxRate(code);
    if (rate === null) return fmtUsd(n);
    return formatMoney(n * rate, code);
  };

  // The provider returns its own currency (DeepSeek bills in CNY); convert it
  // through the USD-based table into the currency picked in Settings.
  const fmtBalance = (balance) => {
    if (!balance || !Number.isFinite(Number(balance.total))) return '—';
    const code = (homeSettings.currency || 'USD').toUpperCase();
    const target = fxRate(code);
    const source = fxRate(String(balance.currency || 'CNY').toUpperCase());
    if (target === null || source === null) {
      return formatMoney(Number(balance.total), String(balance.currency || 'CNY').toUpperCase());
    }
    return formatMoney((Number(balance.total) / source) * target, code);
  };
  const fmtTokens = (n) => {
    if (!Number.isFinite(n)) return '—';
    if (n >= 1e9) return (n / 1e9).toFixed(1) + 'B';
    if (n >= 1e6) return (n / 1e6).toFixed(1) + 'M';
    if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K';
    return String(Math.round(n));
  };
  const fmtInt = (n) => Number.isFinite(n) ? Math.round(n).toLocaleString('en-US') : '—';
  const fmtMs = (ms) => {
    if (!Number.isFinite(ms) || ms <= 0) return '—';
    if (ms < 1000) return Math.round(ms) + 'ms';
    const s = ms / 1000;
    if (s < 10) return s.toFixed(1) + 's';
    if (s < 60) return Math.round(s) + 's';
    const m = Math.floor(s / 60);
    return m + 'm ' + Math.round(s % 60) + 's';
  };
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    // A draft that is being dismissed stays in the DOM with opacity 0.
    for (let node = el; node && node !== document.body; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
    }
    return true;
  }

  function findDraftHeading(main) {
    const nodes = [...main.querySelectorAll('h1,h2,h3,[class*="text-2xl"],[class*="text-3xl"]')];
    let fallback = null;
    for (const el of nodes) {
      if (!isVisible(el)) continue;
      const text = (el.textContent || '').trim();
      if (!text || text.length < 8 || text.length > 180) continue;
      const r = el.getBoundingClientRect();
      if (r.top < 60 || r.width < 160) continue;
      const style = getComputedStyle(el);
      const size = parseFloat(style.fontSize || '0');
      // The app's draft column has a stable class; trust it regardless of locale.
      if (el.closest('.oc-draft-center')) return { el, confident: true };
      if (TITLE_RE.test(text)) return { el, confident: true };
      if (!fallback && size >= 24 && r.left > window.innerWidth * 0.15 && r.right < window.innerWidth * 0.85) {
        fallback = { el, confident: false };
      }
    }
    return fallback;
  }

  function lowestCommonAncestor(a, b) {
    const seen = new Set();
    for (let node = a; node; node = node.parentElement) seen.add(node);
    for (let node = b; node; node = node.parentElement) {
      if (seen.has(node)) return node;
    }
    return null;
  }

  function ensureLayoutStyle() {
    if (document.getElementById(LAYOUT_STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = LAYOUT_STYLE_ID;
    style.textContent = LAYOUT_CSS;
    document.head.appendChild(style);
  }

  function clearDesktopLayout() {
    if (layoutRoot) layoutRoot.removeAttribute('data-och-home-stats-draft');
    if (composerWrap) composerWrap.classList.remove('och-home-stats-composer');
    layoutRoot = null;
    composerWrap = null;
  }

  function findMountPoint() {
    const inputs = [...document.querySelectorAll('[data-chat-input="true"]')];
    const input =
      inputs.find((el) => !el.closest('[data-chat-column="pinned"]') && isVisible(el)) ||
      inputs.find((el) => !el.closest('[data-chat-column="pinned"]')) ||
      inputs[0];
    if (!input) return null;
    const main = input.closest('main') || document.body;
    const form = input.closest('form');

    // Compact drafts (mini chat / mobile / VS Code) put the heading in
    // .oc-draft-center. Desktop drafts put it in the composer form instead
    // (.chat-input-column > h1), with no .oc-draft-center at all.
    let heading = null;
    let confident = false;
    let desktop = false;
    const draftCenter = [...main.querySelectorAll('.oc-draft-center')].find(isVisible) || null;
    if (draftCenter) {
      heading = [...draftCenter.querySelectorAll('h1,h2,h3')].find(isVisible) || null;
      confident = !!heading;
    }
    if (!heading && form) {
      // The desktop draft heading is hidden by our layout CSS, so presence in
      // the form is the marker, not visibility.
      const formHeading = form.querySelector('h1');
      if (formHeading) {
        heading = formHeading;
        confident = true;
        desktop = true;
      }
    }
    if (!heading) {
      if (main.querySelector('[data-message-id]')) return null;
      const found = findDraftHeading(main);
      heading = found?.el || null;
      confident = !!found?.confident;
    }
    // A fallback heading in a conversation is not a draft screen.
    if (heading && !confident && main.querySelector('[data-message-id]')) return null;

    if (desktop) {
      const bound = input.closest('[data-composer-bound]');
      if (!bound || !isVisible(bound)) return null;
      return { mode: 'desktop', container: bound, before: bound.firstChild, form };
    }

    // Prefer the heading's own column (the app's .oc-draft-center): it is the
    // scrollable centre of the empty screen. Fall back to the common ancestor
    // of the composer and the heading.
    let container = null;
    if (heading && heading.parentElement) {
      const parent = heading.parentElement;
      if (parent.getBoundingClientRect().width >= 560) container = parent;
    }
    if (!container) {
      container = heading ? lowestCommonAncestor(input, heading) : input;
      while (container && container !== main && container.getBoundingClientRect().width < 560) {
        container = container.parentElement;
      }
    }
    if (!container || container === document.body) container = main;

    let anchor = heading || input;
    while (anchor && anchor.parentElement && anchor.parentElement !== container) {
      anchor = anchor.parentElement;
    }
    if (!anchor || anchor.parentElement !== container) return null;
    return { mode: 'compact', before: anchor, container };
  }

  // Same gear as the chat turn-stats settings, so the two panels read alike.
  const GEAR_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2Z"/><path d="M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z"/></svg>`;

  // Theme variables are inherited from the app into the shadow root, so a
  // live theme switch needs no re-render here. Only fallbacks live in CSS.
  const STYLE = `
    :host { display: block; width: 100%; max-width: 860px; align-self: stretch; margin: 0 auto 30px; color: var(--foreground, #e9e7de); font-family: var(--font-sans, system-ui, sans-serif); }
    * { box-sizing: border-box; }
    .wrap { display: flex; flex-direction: column; gap: 8px; position: relative; }
    .cards { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
    .cards.single { grid-template-columns: minmax(0, 1fr); }
    .cards.empty { display: none; }
    @media (max-width: 720px) { .cards { grid-template-columns: 1fr; } }
    .stats-head { position: relative; display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    .stats-kicker { font-size: 10px; letter-spacing: .09em; text-transform: uppercase; color: var(--muted-foreground, #9a988f); font-weight: 700; }
    .stats-actions { display: flex; align-items: center; gap: 10px; min-width: 0; }
    .stats-updated { font-size: 10px; color: var(--muted-foreground, #9a988f); white-space: nowrap; }
    @media (max-width: 560px) { .stats-updated { display: none; } }
    .stats-settings { display: inline-flex; align-items: center; gap: 6px; padding: 5px 9px; border: 1px solid var(--border, var(--edge, #3a3a34)); border-radius: 8px; background: var(--surface-elevated, #24241f); color: var(--foreground, #e9e7de); font: inherit; font-size: 11px; font-weight: 700; letter-spacing: .01em; cursor: pointer; }
    .stats-settings:hover { border-color: color-mix(in srgb, var(--foreground, #e9e7de) 22%, var(--border, var(--edge, #3a3a34))); background: color-mix(in srgb, var(--surface-elevated, #24241f) 82%, var(--foreground, #e9e7de)); }
    .stats-settings svg { width: 14px; height: 14px; flex: 0 0 auto; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }
    .settings-pop { position: fixed; z-index: 10000; width: 238px; padding: 10px 12px; border: 1px solid var(--border, var(--edge, #3a3a34)); border-radius: 10px; background: var(--surface-elevated, #24241f); box-shadow: 0 14px 34px rgba(0,0,0,.35); }
    .settings-pop[hidden] { display: none; }
    .settings-title { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 6px; font-size: 12px; font-weight: 700; }
    .settings-title button { width: 20px; height: 20px; border: 0; border-radius: 4px; background: transparent; color: var(--muted-foreground, #9a988f); font: inherit; font-size: 15px; line-height: 1; cursor: pointer; }
    .settings-title button:hover { background: color-mix(in srgb, var(--foreground, #e9e7de) 8%, transparent); color: var(--foreground, #e9e7de); }
    .set-io { display: flex; gap: 6px; margin-top: 10px; }
    .set-io button,
    .set-import {
      flex: 1 1 0;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      height: 26px;
      border: 1px solid var(--border, var(--edge, #3a3a34));
      border-radius: 6px;
      background: transparent;
      color: var(--foreground, #e9e7de);
      font: inherit;
      font-size: 11px;
      cursor: pointer;
    }
    .set-io button:hover,
    .set-import:hover { background: color-mix(in srgb, var(--foreground, #e9e7de) 8%, transparent); }
    .set-opt { display: flex; align-items: center; gap: 7px; min-height: 22px; padding: 2px 0; font-size: 12px; color: var(--foreground, #e9e7de); cursor: pointer; }
    .set-opt input { width: 14px; height: 14px; margin: 0; flex: 0 0 14px; accent-color: var(--chart-1, #7fb7d9); }
    .set-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 8px; font-size: 12px; color: var(--foreground, #e9e7de); }
    .set-row select {
      max-width: 132px; padding: 2px 6px; border-radius: 6px; font: inherit; font-size: 12px;
      color: var(--foreground, #e9e7de); background: var(--surface-muted, rgba(255, 255, 255, .06));
      border: 1px solid var(--border, var(--edge, #3a3a34)); cursor: pointer;
    }
    .set-row input[type="number"] {
      width: 64px; padding: 2px 6px; border-radius: 6px; font: inherit; font-size: 12px;
      color: var(--foreground, #e9e7de); background: var(--surface-muted, rgba(255, 255, 255, .06));
      border: 1px solid var(--border, var(--edge, #3a3a34));
    }
    .set-note { margin-top: 4px; font-size: 10px; line-height: 1.35; color: var(--muted-foreground, #9a988f); }
    .day-pop { position: fixed; z-index: 20; width: 224px; max-height: 70vh; overflow: auto; padding: 10px 12px; border: 1px solid var(--border, var(--edge, #3a3a34)); border-radius: 10px; background: var(--surface-elevated, #24241f); color: var(--foreground, #e9e7de); box-shadow: 0 14px 34px rgba(0,0,0,.4); font-size: 12px; }
    .day-pop[hidden] { display: none; }
    .day-title { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 6px; font-weight: 700; font-size: 12px; }
    .day-title button { width: 20px; height: 20px; border: 0; border-radius: 4px; background: transparent; color: var(--muted-foreground, #9a988f); font: inherit; font-size: 15px; line-height: 1; cursor: pointer; }
    .day-title button:hover { background: color-mix(in srgb, var(--foreground, #e9e7de) 8%, transparent); color: var(--foreground, #e9e7de); }
    .day-row { display: flex; justify-content: space-between; gap: 12px; padding: 2px 0; color: var(--muted-foreground, #9a988f); }
    .day-row b { color: var(--foreground, #e9e7de); font-weight: 600; font-variant-numeric: tabular-nums; }
    .day-hint { margin-left: auto; font-size: 9px; color: var(--muted-foreground, #9a988f); }
    .day-sessions { display: flex; flex-direction: column; gap: 3px; margin-top: 7px; padding-top: 7px; border-top: 1px solid var(--border, var(--edge, #3a3a34)); }
    .day-sessions-title { display: flex; justify-content: space-between; gap: 8px; font-size: 9px; letter-spacing: .08em; text-transform: uppercase; color: var(--muted-foreground, #9a988f); font-weight: 700; }
    .day-sessions-hint { font-weight: 500; letter-spacing: 0; text-transform: none; font-size: 9px; }
    .day-session { display: flex; justify-content: space-between; gap: 8px; min-width: 0; margin: 0 -2px; padding: 1px 2px; border-radius: 4px; font-size: 11px; color: var(--muted-foreground, #9a988f); cursor: grab; user-select: none; }
    .day-session:hover { background: color-mix(in srgb, var(--foreground, #e9e7de) 7%, transparent); }
    .day-session:active { cursor: grabbing; }
    .day-session .name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .day-session .meta { color: var(--foreground, #e9e7de); font-weight: 600; white-space: nowrap; font-variant-numeric: tabular-nums; }
    .day-more { font-size: 10px; color: var(--muted-foreground, #9a988f); }
    .card { min-width: 0; min-height: var(--och-home-min-height, 0); border: 1px solid var(--border, var(--edge, #3a3a34)); background: var(--surface-elevated, #24241f); border-radius: calc(var(--radius, 8px) + 2px); padding: 12px 14px; }
    .head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 8px; }
    .label { font-size: 10px; letter-spacing: .09em; text-transform: uppercase; color: var(--muted-foreground, #9a988f); font-weight: 600; }
    .sub { font-size: 11px; color: var(--muted-foreground, #9a988f); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .big { font-size: 26px; line-height: 1.05; font-weight: 650; letter-spacing: -.02em; font-variant-numeric: tabular-nums; }
    .big small { font-size: 12px; font-weight: 500; color: var(--muted-foreground, #9a988f); letter-spacing: 0; margin-left: 4px; }
    .metrics { display: flex; gap: 14px; margin-top: 8px; flex-wrap: wrap; }
    .cost-card { display: flex; gap: 16px; align-items: stretch; }
    .cost-main { flex: 1 1 auto; min-width: 0; }
    .cost-total { flex: 0 0 auto; min-width: 126px; display: flex; flex-direction: column; justify-content: center; align-items: flex-end; text-align: right; border-left: 1px solid var(--border, var(--edge, #3a3a34)); padding-left: 14px; }
    .total-cost { font-size: 22px; font-weight: 650; letter-spacing: -.02em; font-variant-numeric: tabular-nums; }
.balance-cost { font-size: 27px; font-weight: 700; letter-spacing: -.02em; font-variant-numeric: tabular-nums; line-height: 1.1; }
.balance-label { margin-top: 1px; font-size: 10px; letter-spacing: .09em; text-transform: uppercase; color: var(--muted-foreground, #9a988f); font-weight: 600; }
.side-sep { display: block; width: 100%; height: 1px; margin: 8px 0; background: var(--border, var(--edge, #3a3a34)); }
    .total-label { margin-top: 1px; font-size: 10px; letter-spacing: .09em; text-transform: uppercase; color: var(--muted-foreground, #9a988f); font-weight: 600; }
    .total-value { margin-top: 6px; font-size: 30px; font-weight: 650; line-height: 1; letter-spacing: -.03em; font-variant-numeric: tabular-nums; }
    .total-unit { margin-top: 2px; font-size: 10px; color: var(--muted-foreground, #9a988f); }
    @media (max-width: 720px) {
      .cost-card { flex-direction: column; }
      .cost-total { border-left: 0; border-top: 1px solid var(--border, var(--edge, #3a3a34)); padding-left: 0; padding-top: 10px; align-items: flex-start; text-align: left; }
    }
    .metric { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
    .metric .k { font-size: 10px; color: var(--muted-foreground, #9a988f); }
    .metric .v { font-size: 13px; font-weight: 600; font-variant-numeric: tabular-nums; white-space: nowrap; }
.metric[title], .big[title], .big small[title], .head[title], .day-hint[title] { cursor: help; }
    .timing { display: flex; gap: 12px; margin-top: 9px; padding-top: 9px; border-top: 1px solid var(--border, var(--edge, #3a3a34)); }
    .timing .metric .v { color: var(--surface-elevated-foreground, #e9e7de); }
    .heat { display: flex; flex-direction: column; gap: 4px; }
    .heat-body { display: flex; gap: 2px; min-width: 0; }
    .heat-scroll {
      flex: 1 1 auto;
      min-width: 0;
      overflow-x: auto;
      overflow-y: hidden;
      scrollbar-width: none;
      cursor: grab;
      user-select: none;
    }
    .heat-scroll.dragging { cursor: grabbing; user-select: none; }
    .heat-scroll::-webkit-scrollbar { display: none; }
    .months { display: grid; grid-template-columns: repeat(52, var(--och-heat-cell, 12px)); gap: 2px; font-size: 8px; color: var(--muted-foreground, #9a988f); height: 11px; margin-bottom: 4px; }
    .months span { overflow: visible; white-space: nowrap; }
    .daylabels { display: grid; grid-template-rows: repeat(7, var(--och-heat-cell, 12px)); gap: 2px; width: 11px; flex: 0 0 11px; margin-top: 15px; }
    .daylabels span { display: flex; align-items: center; justify-content: flex-end; font-size: 7px; line-height: 1; color: var(--muted-foreground, #9a988f); }
    .grid { display: grid; grid-auto-flow: column; grid-template-columns: repeat(52, var(--och-heat-cell, 12px)); grid-template-rows: repeat(7, var(--och-heat-cell, 12px)); gap: 2px; }
    .cell { width: 100%; aspect-ratio: 1; border-radius: 2px; background: color-mix(in srgb, var(--border, var(--edge, #3a3a34)) 55%, transparent); }
    .cell[data-l="1"] { background: color-mix(in srgb, var(--chart-1, #7fb7d9) 22%, transparent); }
    .cell[data-l="2"] { background: color-mix(in srgb, var(--chart-1, #7fb7d9) 40%, transparent); }
    .cell[data-l="3"] { background: color-mix(in srgb, var(--chart-1, #7fb7d9) 62%, transparent); }
    .cell[data-l="4"] { background: color-mix(in srgb, var(--chart-1, #7fb7d9) 82%, transparent); }
    .cell[data-l="5"] { background: var(--chart-1, #7fb7d9); }
    .legend { display: flex; align-items: center; justify-content: flex-end; gap: 4px; font-size: 9px; color: var(--muted-foreground, #9a988f); margin-top: 5px; }
    .legend .cell { width: 7px; height: 7px; }
    .foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 10px; color: var(--muted-foreground, #9a988f); padding: 0 2px; }
    .foot button { appearance: none; border: 0; background: transparent; color: inherit; font: inherit; cursor: pointer; padding: 2px 4px; border-radius: 4px; }
    .foot button:hover { background: color-mix(in srgb, var(--foreground, #e9e7de) 8%, transparent); color: var(--foreground, #e9e7de); }
    .empty { font-size: 11px; color: var(--muted-foreground, #9a988f); }
  `;

  function level(calls, max) {
    if (!calls || !max) return 0;
    const ratio = calls / max;
    if (ratio >= 0.85) return 5;
    if (ratio >= 0.6) return 4;
    if (ratio >= 0.38) return 3;
    if (ratio >= 0.18) return 2;
    return 1;
  }

  function heatmap(data) {
    const days = data.days || [];
    const byKey = new Map(days.map((d) => [d.date, d]));
    const max = Math.max(0, ...days.map((d) => d.calls));
    // End on the current week's Sunday so columns are full weeks.
    const end = new Date();
    end.setHours(0, 0, 0, 0);
    end.setDate(end.getDate() + (7 - ((end.getDay() + 6) % 7)) - 1);
    const weeks = 52;
    const start = new Date(end);
    start.setDate(start.getDate() - weeks * 7 + 1);
    const cells = [];
    const monthLabels = [];
    let lastMonth = -1;
    for (let w = 0; w < weeks; w += 1) {
      const col = [];
      for (let d = 0; d < 7; d += 1) {
        const date = new Date(start);
        date.setDate(date.getDate() + w * 7 + d);
        const key = date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0');
        const item = byKey.get(key);
        col.push({ key, item, level: level(item ? item.calls : 0, max) });
        if (d === 0 && date.getMonth() !== lastMonth && w < weeks - 1) {
          lastMonth = date.getMonth();
          monthLabels.push({ col: w, text: date.toLocaleString('en-US', { month: 'short' }) });
        }
      }
      cells.push(col);
    }
    const months = monthLabels.map((m) => `<span style="grid-column:${m.col + 1}">${m.text}</span>`).join('');
    const columns = cells.map((col) => col.map((c) => {
      const d = c.item;
      const title = d
        ? `${c.key} · ${fmtInt(d.calls)} steps · ${fmtMoney(d.cost)} · TTFT ${fmtMs(d.ttftMs)} · ${d.tokPerSec ?? '—'} tok/s`
        : `${c.key} · no activity`;
      return `<div class="cell" data-l="${c.level}" data-day="${c.key}" ${d ? 'tabindex="0" role="button"' : ''} title="${esc(title)}" aria-label="${esc(title)}"></div>`;
    }).join('')).join('');
    return `
      <div class="months">${months}</div>
      <div class="grid">${columns}</div>
    `;
  }

  function dayDetails(key, item) {
    const date = new Date(`${key}T00:00:00`);
    const label = date.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
    const head = `<div class="day-title"><span>${esc(label)}</span><button type="button" data-day-close aria-label="Close">×</button></div>`;
    if (!item) return `${head}<div class="day-row"><span>No activity</span><b>—</b></div>`;
    const list = Array.isArray(item.sessionList) ? item.sessionList : [];
    const sessions = list.length
      ? `<div class="day-sessions"><div class="day-sessions-title"><span>Sessions · ${fmtInt(item.sessions || list.length)}</span><span class="day-sessions-hint">click · drag</span></div>${list
          .map(
            (session) =>
              `<div class="day-session" draggable="true" data-session-id="${esc(session.id)}" data-session-title="${esc(session.title || session.id)}" title="Open session · drag to insert the name"><span class="name">${esc(session.title || session.id.slice(0, 14))}</span><span class="meta">${fmtMoney(session.cost)} · ${fmtInt(session.calls)}</span></div>`,
          )
          .join('')}${item.sessions > list.length ? `<div class="day-more">+${item.sessions - list.length} more</div>` : ''}</div>`
      : `<div class="day-row"><span>Sessions</span><b>${fmtInt(item.sessions || 0)}</b></div>`;
    return `${head}
      <div class="day-row"><span>Cost</span><b>${fmtMoney(item.cost)}</b></div>
      <div class="day-row"><span>Steps</span><b>${fmtInt(item.calls)}</b></div>
      <div class="day-row"><span>TTFT</span><b>${fmtMs(item.ttftMs)}</b></div>
      <div class="day-row"><span>Speed</span><b>${item.tokPerSec ?? '—'} tok/s</b></div>
      <div class="day-row"><span>Generated</span><b>${fmtTokens((item.output || 0) + (item.reasoning || 0))}</b></div>
      ${sessions}`;
  }

  const SESSION_MIME = 'application/x-openchamber-session';

  function openSessionById(id) {
    if (!id) return;
    const url = new URL(window.location.href);
    url.searchParams.set('session', id);
    url.searchParams.delete('message');
    window.location.assign(url.toString());
  }

  function insertSessionTitle(title) {
    const editor =
      document.querySelector('[data-chat-input="true"][contenteditable="true"]') ||
      document.querySelector('[data-chat-input="true"]') ||
      document.querySelector('.cm-content[contenteditable="true"]') ||
      document.querySelector('form[data-prompt-history-search-owner="true"] [contenteditable="true"]');
    if (!editor) return false;
    editor.focus();
    const text = title.endsWith(' ') ? title : `${title} `;
    const before = editor.textContent || '';
    const transfer = new DataTransfer();
    transfer.setData('text/plain', text);
    const paste = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(paste, 'clipboardData', { value: transfer });
    editor.dispatchEvent(paste);
    setTimeout(() => {
      if ((editor.textContent || '') !== before) return;
      editor.focus();
      document.execCommand('insertText', false, text);
    }, 0);
    return true;
  }

  function onSessionDragOver(event) {
    const types = event.dataTransfer?.types;
    if (!types || !Array.from(types).includes(SESSION_MIME)) return;
    const composer = event.target?.closest?.(
      'form[data-prompt-history-search-owner="true"], [data-composer-bound="true"]',
    );
    if (!composer) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  }

  function onSessionDrop(event) {
    const transfer = event.dataTransfer;
    if (!transfer || !Array.from(transfer.types || []).includes(SESSION_MIME)) return;
    const composer = event.target?.closest?.(
      'form[data-prompt-history-search-owner="true"], [data-composer-bound="true"]',
    );
    if (!composer) return;
    event.preventDefault();
    event.stopPropagation();
    const title = transfer.getData('text/plain') || transfer.getData(SESSION_MIME);
    if (title) insertSessionTitle(title);
  }

  function placeSettingsPop() {
    if (!shadow) return;
    const pop = shadow.querySelector('[data-settings-pop]');
    const button = shadow.querySelector('[data-settings]');
    if (!pop || pop.hidden || !button) return;
    const rect = button.getBoundingClientRect();
    const width = pop.offsetWidth || 238;
    const height = pop.offsetHeight || 320;
    const left = Math.min(window.innerWidth - width - 8, Math.max(8, rect.right - width));
    let top = rect.bottom + 6;
    if (top + height > window.innerHeight - 8) top = Math.max(8, rect.top - height - 6);
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
  }

  function render() {
    if (!shadow) return;
    if (shadow.host) {
      const height = Math.max(0, Math.min(480, Math.round(Number(homeSettings.minHeight) || 0)));
      shadow.host.style.setProperty('--och-home-min-height', height ? `${height}px` : '0px');
      // A taller card gives the day squares more room: seven rows plus the
      // month row, legend and padding have to fit inside it.
      const cell = height ? Math.max(12, Math.min(56, Math.floor((height - 100) / 7))) : 12;
      shadow.host.style.setProperty('--och-heat-cell', `${cell}px`);
    }
    if (!data || !data.ok) {
      shadow.innerHTML = `<style>${STYLE}</style><div class="wrap"><div class="foot"><span>${data && data.error ? 'stats: ' + esc(data.error) : 'stats unavailable'}</span><button type="button" data-refresh>retry</button></div></div>`;
      shadow.querySelector('[data-refresh]')?.addEventListener('click', () => load(true));
      return;
    }
    const t = data.today;
    const d7 = data.d7;
    const d30 = data.d30;
    const cacheShare = d30.input + d30.cacheRead > 0 ? Math.round((d30.cacheRead / (d30.input + d30.cacheRead)) * 100) : null;
    const ago = Math.max(0, Math.round((Date.now() - data.generatedAt) / 1000));
    const agoText = ago < 60 ? 'just now' : `${Math.round(ago / 60)}m ago`;
    const timings = d7;
    const all = data.all || d30;
    const allTokens = all.input + all.output + all.reasoning + all.cacheRead + (all.cacheWrite || 0);
    const tip = {
      costToday: 'Стоимость всех шагов модели за сегодня.',
      steps: 'Сколько шагов модели выполнено сегодня.',
      d7: 'Стоимость за последние 7 дней.',
      d30: 'Стоимость за последние 30 дней.',
      cache: 'Доля входных токенов, прочитанных из кэша. Выше — дешевле и быстрее.',
      ttft: 'Среднее время до первого токена за 7 дней. Ниже — лучше.',
      speed: 'Сгенерированных токенов в секунду за 7 дней.',
      step: 'Средняя длительность одного шага модели за 7 дней.',
      all: 'Стоимость и токены за всё время.',
      activity: 'Дни с активностью и текущая серия подряд.',
      day: 'Открыть детали дня: стоимость, шаги, TTFT, скорость, сессии.',
    };
    const allTitle = `${tip.all} input ${fmtTokens(all.input)} · output ${fmtTokens(all.output)} · reasoning ${fmtTokens(all.reasoning)} · cache read ${fmtTokens(all.cacheRead)} · cache write ${fmtTokens(all.cacheWrite || 0)}`;
    const showCost = homeSettings.cost !== false;
    const showAll = homeSettings.allTime !== false;
    const showBalance =
      homeSettings.balance !== false && Boolean(data.balance) && Number.isFinite(Number(data.balance?.total));
    const showTimings = homeSettings.timings !== false;
    const showActivity = homeSettings.activity !== false;
    const cardCount = (showCost ? 1 : 0) + (showActivity ? 1 : 0);
    const cardsClass = cardCount === 1 ? ' single' : cardCount === 0 ? ' empty' : '';
    const option = (key, label) =>
      `<label class="set-opt"><input type="checkbox" data-opt="${key}" ${homeSettings[key] !== false ? 'checked' : ''}><span>${label}</span></label>`;
    const currencyCode = (homeSettings.currency || 'USD').toUpperCase();
    const rates = (data.fx && data.fx.rates) || null;
    const currencyChoices = CURRENCY_CHOICES.filter(
      (code) => code === 'USD' || (rates && Number(rates[code]) > 0),
    );
    if (!currencyChoices.includes(currencyCode)) currencyChoices.push(currencyCode);
    const currencySelect = `<label class="set-row"><span>Currency</span><select data-currency>${currencyChoices
      .map((code) => `<option value="${code}"${code === currencyCode ? ' selected' : ''}>${code}</option>`)
      .join('')}</select></label>`;
    const fxNote = (() => {
      if (!rates) return 'No rates yet: costs show in USD until the collector fetches them.';
      const rate = currencyCode === 'USD' ? 1 : Number(rates[currencyCode]);
      const digits = rate >= 10 ? 2 : rate >= 1 ? 3 : 4;
      const head = Number.isFinite(rate) && rate > 0
        ? `1 USD = ${rate.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })} ${currencyCode}`
        : 'rate unavailable';
      const extra = [];
      if (data.fx.date) extra.push(`rates ${data.fx.date}`);
      const stamp = Number(data.fx.fetchedAt);
      if (stamp > 0) {
        const hours = Math.round((Date.now() - stamp) / 3600000);
        extra.push(hours < 1 ? 'fetched just now' : `fetched ${hours}h ago`);
      }
      if (data.fx.stale) extra.push('stale, last good rates');
      const title = [head, data.fx.source ? `source ${data.fx.source}` : null, ...extra].filter(Boolean).join(' · ');
      const short = [head, data.fx.source].filter(Boolean).join(' · ');
      return `<span title="${esc(title)}">${esc(short)}</span>`;
    })();
    // Re-renders (every data refresh) must not shove the strip back to the end.
    const previousHeat = shadow.querySelector('.heat-scroll');
    const previousHeatLeft = previousHeat ? previousHeat.scrollLeft : null;
    const previousHeatAtEnd = previousHeat
      ? previousHeat.scrollLeft >= previousHeat.scrollWidth - previousHeat.clientWidth - 2
      : true;
    shadow.innerHTML = `
      <style>${STYLE}</style>
      <div class="wrap">
        <div class="stats-head">
          <span class="stats-kicker">Session stats</span>
          <div class="stats-actions">
            <span class="stats-updated">updated ${agoText}</span>
            <button type="button" class="stats-settings" data-settings aria-expanded="${settingsOpen}">${GEAR_SVG}<span>Settings</span></button>
          </div>
          <div class="settings-pop" data-settings-pop ${settingsOpen ? '' : 'hidden'}>
            <div class="settings-title"><span>Home stats</span><button type="button" data-settings-close aria-label="Close">×</button></div>
            ${option('cost', 'Cost card')}
            ${option('allTime', 'All-time block')}
            ${option('balance', 'Balance')}
            ${option('timings', 'TTFT / speed / step')}
            ${option('activity', 'Activity heatmap')}
            <label class="set-row"><span>Card height</span><input type="number" min="0" max="480" step="10" data-min-height value="${Math.round(Number(homeSettings.minHeight) || 0)}"></label>
            ${currencySelect}
            <div class="set-note">${fxNote}</div>
            <div class="set-io">
              <button type="button" data-export>Export</button>
              <label class="set-import">Import<input type="file" data-import accept="application/json" hidden></label>
            </div>
          </div>
        </div>
        <div class="cards${cardsClass}">
          ${showCost ? `
          <div class="card cost-card">
            <div class="cost-main">
              <div class="head"><span class="label">today</span><span class="sub">Cost</span></div>
              <div class="big" title="${tip.costToday}">${fmtMoney(t.cost)}<small title="${tip.steps}">${fmtInt(t.calls)} steps</small></div>
              <div class="metrics">
                <div class="metric" title="${tip.d7}"><span class="k">7 days</span><span class="v">${fmtMoney(d7.cost)}</span></div>
                <div class="metric" title="${tip.d30}"><span class="k">30 days</span><span class="v">${fmtMoney(d30.cost)}</span></div>
                <div class="metric" title="${tip.cache}"><span class="k">cache hit</span><span class="v">${cacheShare === null ? '—' : cacheShare + '%'}</span></div>
              </div>
              ${showTimings ? `<div class="timing">
                <div class="metric" title="${tip.ttft}"><span class="k">TTFT · 7d</span><span class="v">${fmtMs(timings.ttftMs)}</span></div>
                <div class="metric" title="${tip.speed}"><span class="k">speed</span><span class="v">${timings.tokPerSec ?? '—'} tok/s</span></div>
                <div class="metric" title="${tip.step}"><span class="k">step</span><span class="v">${fmtMs(timings.stepMs)}</span></div>
              </div>` : ''}
            </div>
            ${showAll || showBalance ? `<div class="cost-total" title="${esc(
              showBalance
                ? `DeepSeek balance ${fmtBalance(data.balance)} (${formatMoney(
                    Number(data.balance.total),
                    String(data.balance.currency || 'CNY').toUpperCase(),
                  )})`
                : allTitle,
            )}">
              ${showBalance ? `<span class="balance-cost">${fmtBalance(data.balance)}</span>
              <span class="balance-label">balance</span>` : ''}
              ${showBalance && showAll ? '<span class="side-sep"></span>' : ''}
              ${showAll ? `<span class="total-cost">${fmtMoney(all.cost)}</span>
              <span class="total-label">all time</span>
              <span class="total-value">${fmtTokens(allTokens)}</span>
              <span class="total-unit">tokens</span>` : ''}
            </div>` : ''}
          </div>` : ''}
          ${showActivity ? `
          <div class="card">
            <div class="head" title="${tip.activity}"><span class="label">Activity</span><span class="sub">${fmtInt(data.activeDays)} active · ${data.streak}d streak</span></div>
            <div class="heat">
              <div class="heat-body">
                <div class="daylabels"><span>Mon</span><span></span><span>Wed</span><span></span><span>Fri</span><span></span><span>Sun</span></div>
                <div class="heat-scroll">${heatmap(data)}</div>
              </div>
            </div>
            <div class="legend"><span>less</span><span class="cell" data-l="0"></span><span class="cell" data-l="1"></span><span class="cell" data-l="2"></span><span class="cell" data-l="3"></span><span class="cell" data-l="5"></span><span>more</span><span class="day-hint" title="${tip.day}">click a day</span></div>
          </div>` : ''}
        </div>
        ${cardCount === 0 ? '<div class="empty">All cards are hidden. Open Settings to turn them back on.</div>' : ''}
        <div class="day-pop" data-day-pop hidden></div>
      </div>
    `;
    shadow.querySelector('[data-refresh]')?.addEventListener('click', () => load(true));
    const settingsButton = shadow.querySelector('[data-settings]');
    const settingsPop = shadow.querySelector('[data-settings-pop]');
    settingsButton?.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      settingsOpen = !settingsOpen;
      if (settingsPop) settingsPop.hidden = !settingsOpen;
      settingsButton.setAttribute('aria-expanded', String(settingsOpen));
      const dayPop = shadow.querySelector('[data-day-pop]');
      if (settingsOpen && dayPop) dayPop.hidden = true;
      if (settingsOpen) placeSettingsPop();
    });
    shadow.querySelector('[data-settings-close]')?.addEventListener('click', (event) => {
      event.preventDefault();
      settingsOpen = false;
      render();
    });
    shadow.querySelectorAll('[data-opt]').forEach((input) => {
      input.addEventListener('change', () => {
        homeSettings[input.getAttribute('data-opt')] = input.checked;
        saveHomeSettings();
        settingsOpen = true;
        render();
      });
    });
    shadow.querySelector('[data-currency]')?.addEventListener('change', (event) => {
      event.stopPropagation();
      homeSettings.currency = String(event.currentTarget.value || 'USD').toUpperCase();
      saveHomeSettings();
      settingsOpen = true;
      render();
    });
    shadow.querySelector('[data-min-height]')?.addEventListener('change', (event) => {
      event.stopPropagation();
      const value = Math.max(0, Math.min(480, Math.round(Number(event.currentTarget.value) || 0)));
      homeSettings.minHeight = value;
      saveHomeSettings();
      settingsOpen = true;
      render();
    });
    if (settingsOpen) placeSettingsPop();
    shadow.querySelector('[data-export]')?.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      let turn = null;
      try {
        const raw = localStorage.getItem(TURN_SETTINGS_KEY);
        turn = raw ? JSON.parse(raw) : null;
      } catch {
        turn = null;
      }
      const payload = {
        app: 'och-home-stats',
        version: 1,
        exportedAt: new Date().toISOString(),
        settings: {
          [HOME_SETTINGS_KEY]: homeSettings,
          [TURN_SETTINGS_KEY]: turn && typeof turn === 'object' ? turn : TURN_DEFAULTS,
        },
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = 'och-interface-settings.json';
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    });
    shadow.querySelector('[data-import]')?.addEventListener('change', async (event) => {
      const input = event.currentTarget;
      const file = input.files && input.files[0];
      if (!file) return;
      try {
        const payload = JSON.parse(await file.text());
        const settings = payload && typeof payload.settings === 'object' ? payload.settings : payload;
        const home = settings && settings[HOME_SETTINGS_KEY];
        const turn = settings && settings[TURN_SETTINGS_KEY];
        if (home && typeof home === 'object') {
          localStorage.setItem(HOME_SETTINGS_KEY, JSON.stringify(home));
        }
        if (turn && typeof turn === 'object') {
          localStorage.setItem(TURN_SETTINGS_KEY, JSON.stringify(turn));
        }
        location.reload();
      } catch {
        input.value = '';
      }
    });
    const dayPop = shadow.querySelector('[data-day-pop]');
    const heatScroll = shadow.querySelector('.heat-scroll');
    if (heatScroll) {
      // The strip carries a whole year and is wider than the card: open on the
      // latest weeks, slide with Shift+wheel, and keep scrollbars invisible.
      heatScroll.scrollLeft = previousHeatAtEnd ? heatScroll.scrollWidth : previousHeatLeft;
      heatScroll.addEventListener(
        'wheel',
        (event) => {
          if (!event.shiftKey) return;
          const delta = Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
          if (!delta) return;
          event.preventDefault();
          heatScroll.scrollLeft += delta;
        },
        { passive: false },
      );

      // Mouse drag pages the strip like a map: grab, pull, release. Touch keeps
      // its native scroll, and a plain click still opens the day popover.
      let drag = null;
      let dragSuppressUntil = 0;
      heatScroll.addEventListener('pointerdown', (event) => {
        if (event.pointerType !== 'mouse' || event.button !== 0) return;
        drag = { x: event.clientX, left: heatScroll.scrollLeft, moved: false, id: event.pointerId };
      });
      heatScroll.addEventListener('pointermove', (event) => {
        if (!drag || event.pointerId !== drag.id) return;
        const dx = event.clientX - drag.x;
        if (!drag.moved) {
          if (Math.abs(dx) < 4) return;
          drag.moved = true;
          heatScroll.classList.add('dragging');
          try {
            heatScroll.setPointerCapture(event.pointerId);
          } catch {
            // capture is an optimisation, not a requirement
          }
        }
        heatScroll.scrollLeft = drag.left - dx;
        event.preventDefault();
      });
      const endDrag = (event) => {
        if (!drag) return;
        const moved = drag.moved;
        drag = null;
        heatScroll.classList.remove('dragging');
        if (moved) dragSuppressUntil = Date.now() + 350;
        try {
          heatScroll.releasePointerCapture(event.pointerId);
        } catch {
          // the pointer may already be gone
        }
      };
      heatScroll.addEventListener('pointerup', endDrag);
      heatScroll.addEventListener('pointercancel', endDrag);
      heatScroll.addEventListener(
        'click',
        (event) => {
          if (Date.now() >= dragSuppressUntil) return;
          event.preventDefault();
          event.stopPropagation();
        },
        true,
      );
    }
    shadow.querySelectorAll('.heat .grid .cell[data-day]').forEach((cell) => {
      const open = () => {
        if (!dayPop) return;
        const key = cell.getAttribute('data-day');
        const item = (data.days || []).find((day) => day.date === key) || null;
        dayPop.innerHTML = dayDetails(key, item);
        dayPop.hidden = false;
        if (settingsOpen) {
          settingsOpen = false;
          const pop = shadow.querySelector('[data-settings-pop]');
          const button = shadow.querySelector('[data-settings]');
          if (pop) pop.hidden = true;
          button?.setAttribute('aria-expanded', 'false');
        }
        const rect = cell.getBoundingClientRect();
        const width = dayPop.offsetWidth || 214;
        const height = dayPop.offsetHeight || 170;
        dayPop.style.left = `${Math.max(8, Math.min(window.innerWidth - width - 8, rect.left + rect.width / 2 - width / 2))}px`;
        dayPop.style.top = `${Math.min(window.innerHeight - height - 8, rect.bottom + 6)}px`;
      };
      cell.addEventListener('click', (event) => {
        event.stopPropagation();
        open();
      });
      cell.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        open();
      });
    });
    dayPop?.addEventListener('click', (event) => {
      if (event.target.closest('[data-day-close]')) {
        dayPop.hidden = true;
        return;
      }
      const sessionRow = event.target.closest('.day-session');
      if (sessionRow) {
        event.preventDefault();
        openSessionById(sessionRow.getAttribute('data-session-id'));
      }
    });
    dayPop?.addEventListener('dragstart', (event) => {
      const sessionRow = event.target.closest('.day-session');
      if (!sessionRow || !event.dataTransfer) return;
      const id = sessionRow.getAttribute('data-session-id');
      const title = sessionRow.getAttribute('data-session-title') || id;
      event.dataTransfer.setData(SESSION_MIME, id);
      event.dataTransfer.setData('text/plain', title);
      event.dataTransfer.setData('text/uri-list', `openchamber://session/${id}`);
      event.dataTransfer.effectAllowed = 'copy';
    });
  }

  async function load(force) {
    if (loading) return;
    if (!force && data && Date.now() - fetchedAt < REFRESH_MS) return;
    loading = true;
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 4000);
      const res = await fetch(ENDPOINT + '?t=' + Date.now(), { signal: controller.signal, cache: 'no-store' });
      clearTimeout(timeout);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const next = await res.json();
      const payload = JSON.stringify(next);
      fetchedAt = Date.now();
      // Re-rendering on identical data would drop an open day popover and reset
      // the activity strip while the user is looking at it.
      if (payload !== loadedPayload) {
        loadedPayload = payload;
        data = next;
        render();
      }
    } catch (error) {
      if (!data) {
        data = { ok: false, error: 'service offline' };
        render();
      }
    } finally {
      loading = false;
    }
  }

  function ensure() {
    // Already mounted on a visible draft: the common case while typing in the
    // composer. Avoid rescanning the whole main area on every mutation.
    if (host && host.isConnected) {
      const currentDraft = host.closest('.oc-draft-center');
      if (currentDraft && isVisible(currentDraft)) return;
      const bound = host.closest('[data-composer-bound]');
      if (bound && bound.getAttribute('data-och-home-stats-draft') === 'true' && isVisible(bound)) {
        const form = bound.querySelector('form[data-prompt-history-search-owner]');
        if (form && form.querySelector('h1')) return;
      }
    }
    const point = findMountPoint();
    if (!point) {
      clearDesktopLayout();
      if (host) host.remove();
      window.__ochHomeStats = { mounted: false, at: Date.now() };
      return;
    }
    if (
      point.mode !== 'desktop' &&
      host &&
      host.isConnected &&
      host.parentElement === point.container &&
      host.nextSibling === point.before
    ) {
      return;
    }
    if (!host) {
      host = document.createElement('div');
      host.id = HOST_ID;
      shadow = host.attachShadow({ mode: 'open' });
    }
    if (point.mode === 'desktop') {
      ensureLayoutStyle();
      clearDesktopLayout();
      layoutRoot = point.container;
      layoutRoot.setAttribute('data-och-home-stats-draft', 'true');
      if (point.form) {
        let wrap = point.form;
        while (wrap.parentElement && wrap.parentElement !== point.container) wrap = wrap.parentElement;
        if (wrap && wrap !== point.container && wrap !== point.form) {
          wrap.classList.add('och-home-stats-composer');
          composerWrap = wrap;
        }
      }
      point.container.insertBefore(host, point.before || null);
    } else {
      clearDesktopLayout();
      point.container.insertBefore(host, point.before);
    }
    window.__ochHomeStats = { mounted: true, mode: point.mode, at: Date.now() };
    render();
    load(false);
  }

  let queued = false;
  function schedule() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      ensure();
    });
  }

  function boot() {
    ensure();
    const observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (host && (m.target === host || host.contains(m.target))) continue;
        schedule();
        return;
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    // The app dispatches this when Ctrl+N / New Session opens the draft.
    window.addEventListener('openchamber:open-draft-session', () => {
      schedule();
      load(true);
    });
    window.addEventListener('focus', () => load(true));
    window.addEventListener('resize', placeSettingsPop);
    document.addEventListener('scroll', placeSettingsPop, true);
    timer = setInterval(() => {
      if (!host || !host.isConnected) schedule();
      else if (document.visibilityState === 'visible') load(false);
    }, 5000);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        schedule();
        load(true);
      }
    });
    // Any click outside a popover closes it. The widget lives in a shadow root,
    // so containment is checked against the composed path, not event.target.
    document.addEventListener(
      'pointerdown',
      (event) => {
        if (!shadow) return;
        const path = event.composedPath();
        const inside = (element) => Boolean(element) && path.includes(element);
        const settingsPop = shadow.querySelector('[data-settings-pop]');
        const settingsButton = shadow.querySelector('[data-settings]');
        const dayPop = shadow.querySelector('[data-day-pop]');
        if (settingsOpen && !inside(settingsPop) && !inside(settingsButton)) {
          settingsOpen = false;
          if (settingsPop) settingsPop.hidden = true;
          settingsButton?.setAttribute('aria-expanded', 'false');
        }
        if (dayPop && !dayPop.hidden && !inside(dayPop)) dayPop.hidden = true;
      },
      true,
    );
    document.addEventListener('dragover', onSessionDragOver, true);
    document.addEventListener('drop', onSessionDrop, true);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
})();
