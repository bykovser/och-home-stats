// Collapse the chat activity of one turn into one stats line.
//
// OpenChamber already folds a turn's activity when Settings > Chat > Activity
// is "Collapsed". This script only enriches that native fold row:
//   duration · steps · tokens · tools · created · +A -B · read ... · searches
// The original rows stay one click away through the app's own toggle.
//
// The numbers come from /home-stats-turns.json, written by collect.mjs from the
// OpenCode database. Without that file the native "Activity" label stays as is.

(() => {
  if (window.__ochChatTurns) return;
  window.__ochChatTurns = { mounted: false, turns: 0, applied: 0, at: 0, error: null };

  const STYLE_ID = 'och-chat-turns-style';
  const SPAN_CLASS = 'och-turn-stats';
  const ROW_SELECTOR = '[data-row-key^="fold:"]';
  const STATS_URL = '/home-stats-turns.json';
  const REFRESH_MS = 2 * 60_000;

  const SETTINGS_KEY = 'och-turn-stats-settings-v2';
  const SHOW_FIELDS = [
    ['duration', 'Time'],
    ['tokens', 'Tokens'],
    ['words', 'Words'],
    ['steps', 'Steps'],
    ['thinking', 'Thinking'],
    ['tools', 'Tools'],
    ['code', 'Code'],
    ['web', 'Web'],
    ['memory', 'Memory'],
    ['images', 'Images'],
    ['searches', 'Search'],
    ['created', 'Created'],
    ['diff', 'Diff'],
    ['read', 'Read'],
    ['failed', 'Failed'],
  ];
  const DEFAULT_SHOW = Object.fromEntries(SHOW_FIELDS.map(([key]) => [key, true]));
  const DEFAULT_SETTINGS = { show: { ...DEFAULT_SHOW }, font: 15, timeFont: 17, icon: 16 };

  function loadSettings() {
    try {
      const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) || 'null');
      if (!raw || typeof raw !== 'object') return JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
      return {
        ...DEFAULT_SETTINGS,
        ...raw,
        show: { ...DEFAULT_SHOW, ...(raw.show || {}) },
      };
    } catch {
      return JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
    }
  }

  function saveSettings() {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch {
      // localStorage can be disabled; the panel still works for this page.
    }
  }

  function applySettingsVars() {
    document.documentElement.style.setProperty('--och-turn-font', `${settings.font}px`);
    document.documentElement.style.setProperty('--och-turn-time', `${settings.timeFont}px`);
  }

  let settings = loadSettings();
  applySettingsVars();

  let turns = {};
  let aliases = {};
  let generatedAt = 0;
  let fetchedAt = 0;
  let loading = false;
  let raf = 0;
  let observer = null;

  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    .och-turn-stats-wrap {
      display: flex;
      align-items: center;
      gap: 4px;
      flex: 1 1 auto;
      min-width: 0;
    }
    .${SPAN_CLASS} {
      display: block;
      flex: 1 1 auto;
      min-width: 0;
      overflow: hidden;
      white-space: nowrap;
      text-overflow: ellipsis;
      font-size: var(--och-turn-font, 15px);
      line-height: 1.35;
      font-variant-numeric: tabular-nums;
      color: var(--tools-title, var(--muted-foreground));
    }
    .${SPAN_CLASS} > span { display: inline; }
    .${SPAN_CLASS} .och-time { font-size: var(--och-turn-time, 17px); font-weight: 600; }
    .${SPAN_CLASS} .och-add { color: var(--status-success, #22c55e); }
    .${SPAN_CLASS} .och-del,
    .${SPAN_CLASS} .och-fail { color: var(--status-error, #f25a5a); }
    .${SPAN_CLASS} .och-live { opacity: .75; }
    .och-turn-settings {
      flex: 0 0 auto;
      display: inline-flex !important;
      align-items: center;
      justify-content: center;
      width: 24px !important;
      height: 24px !important;
      min-width: 24px !important;
      min-height: 24px !important;
      max-width: 24px !important;
      max-height: 24px !important;
      padding: 0 !important;
      border: 0;
      border-radius: 6px;
      background: transparent;
      color: var(--muted-foreground);
      opacity: .25 !important;
      cursor: pointer;
      font-size: 14px;
      line-height: 1 !important;
    }
    [data-row-key^="fold:"]:hover .och-turn-settings,
    .och-turn-settings:focus-visible,
    .och-turn-settings[aria-expanded="true"] { opacity: 1 !important; }
    .och-turn-settings:hover {
      background: var(--interactive-hover, rgba(255,255,255,.08));
      color: var(--foreground);
    }
    @media (hover: none) { .och-turn-settings { opacity: .6 !important; } }
    .och-turn-settings-panel {
      position: fixed;
      z-index: 9999;
      width: 286px;
      max-height: 70vh;
      overflow: auto;
      padding: 10px 12px 12px;
      border: 1px solid var(--edge, #3b3b34);
      border-radius: 10px;
      background: var(--surface-elevated, #262621);
      color: var(--surface-foreground, #e9e7de);
      box-shadow: 0 14px 38px rgba(0,0,0,.4);
      font: 12px/1.4 var(--font-sans, system-ui, sans-serif);
    }
    .och-turn-settings-panel .och-set-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 8px;
      font-weight: 600;
      font-size: 13px;
    }
    .och-turn-settings-panel .och-set-close {
      width: 22px;
      height: 22px;
      border: 0;
      border-radius: 5px;
      background: transparent;
      color: var(--muted-foreground);
      cursor: pointer;
      font-size: 16px;
      line-height: 1;
    }
    .och-turn-settings-panel .och-set-close:hover { background: var(--interactive-hover, rgba(255,255,255,.08)); color: var(--foreground); }
    .och-turn-settings-panel .och-set-label {
      margin: 10px 0 5px;
      color: var(--muted-foreground);
      font-size: 11px;
      letter-spacing: .04em;
      text-transform: uppercase;
    }
    .och-turn-settings-panel .och-set-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      grid-auto-rows: 22px;
      gap: 2px 10px;
      align-items: center;
    }
    .och-turn-settings-panel .och-set-check {
      display: flex;
      align-items: center;
      gap: 6px;
      min-height: 22px;
      min-width: 0;
      cursor: pointer;
    }
    .och-turn-settings-panel .och-set-check input {
      width: 14px;
      height: 14px;
      margin: 0;
      flex: 0 0 14px;
      accent-color: var(--primary, #7fb7d9);
    }
    .och-turn-settings-panel .och-set-range {
      display: grid;
      grid-template-columns: 58px minmax(0, 1fr) 30px;
      align-items: center;
      gap: 6px;
      margin: 4px 0;
    }
    .och-turn-settings-panel .och-set-range input { width: 100%; margin: 0; accent-color: var(--primary, #7fb7d9); }
    .och-turn-settings-panel .och-set-range output { text-align: right; color: var(--muted-foreground); font-variant-numeric: tabular-nums; }
    .och-turn-settings-panel .och-set-reset {
      margin-top: 10px;
      width: 100%;
      height: 28px;
      border: 1px solid var(--edge, #3b3b34);
      border-radius: 6px;
      background: transparent;
      color: var(--foreground);
      cursor: pointer;
      font: inherit;
    }
    .och-turn-settings-panel .och-set-reset:hover { background: var(--interactive-hover, rgba(255,255,255,.08)); }
  `;
  document.head.appendChild(style);

  const fmtDuration = (ms) => {
    const value = Number(ms) || 0;
    if (value < 1000) return `${(value / 1000).toFixed(1)}s`;
    const sec = Math.round(value / 1000);
    if (sec < 60) return `${sec}s`;
    const min = Math.floor(sec / 60);
    const rest = sec % 60;
    if (min < 60) return rest ? `${min}m ${rest}s` : `${min}m`;
    const hours = Math.floor(min / 60);
    const mins = min % 60;
    return mins ? `${hours}h ${mins}m` : `${hours}h`;
  };

  const fmtCompact = (value) => {
    const n = Number(value) || 0;
    if (n < 1000) return String(n);
    const k = n / 1000;
    if (k < 999.5) return `${k.toFixed(k < 10 ? 1 : 0)}k`;
    return `${(n / 1_000_000).toFixed(1)}M`;
  };

  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

  // Icons copied from the DSH client (dsh-client-ui-primitives) and from the
  // custom DSH tools icon, so both clients read the same way.
  const ICONS = {
    foot: {
      box: '0 0 24 24',
      width: 1.5,
      shapes: [
        {
          d: 'M4 16v-2.38C4 11.5 2.97 10.5 3 8c.03-2.72 1.49-6 4.5-6C9.37 2 10 3.8 10 5.5c0 3.11-2 5.66-2 8.68V16a2 2 0 1 1-4 0Z',
        },
        {
          d: 'M20 20v-2.38c0-2.12 1.03-3.12 1-5.62-.03-2.72-1.49-6-4.5-6C14.63 6 14 7.8 14 9.5c0 3.11 2 5.66 2 8.68V20a2 2 0 1 0 4 0Z',
        },
        { d: 'M16 17h4' },
        { d: 'M4 13h4' },
      ],
    },
    think: {
      box: '0 0 16 16',
      width: 0.8,
      shapes: [
        {
          d: 'M10.2854 5.71481C12.9673 8.39663 14.1182 11.5938 12.8562 12.8559C11.5942 14.1179 8.39706 12.9669 5.71518 10.2851C3.03333 7.60323 1.88236 4.40608 3.14441 3.14403C4.40644 1.882 7.6036 3.03297 10.2854 5.71481Z',
        },
        {
          d: 'M10.2854 10.2851C7.6036 12.9669 4.40644 14.1179 3.14441 12.8559C1.88236 11.5938 3.03333 8.39663 5.71518 5.71481C8.39706 3.03297 11.5942 1.882 12.8562 3.14403C14.1182 4.40608 12.9673 7.60323 10.2854 10.2851Z',
        },
        {
          d: 'M8.86291 8.0002C8.86291 8.47549 8.47762 8.86087 8.00224 8.86087C7.52694 8.86087 7.1416 8.47549 7.1416 8.0002C7.1416 7.52485 7.52694 7.13953 8.00224 7.13953C8.47762 7.13953 8.86291 7.52485 8.86291 8.0002Z',
          fill: true,
        },
      ],
    },
    tools: {
      box: '0 0 32 32',
      width: 2,
      shapes: [
        {
          d: 'M27.8,28.2L27.8,28.2c-1.3,1.3-3.3,1.3-4.6,0L17,22l4.6-4.6l6.2,6.2C29.1,24.8,29.1,26.9,27.8,28.2z',
        },
        { tag: 'polygon', points: '6.2,3.5 3.2,6.6 5.5,10.5 9.3,12.8 17.8,21.3 20.9,18.2 12.4,9.7 10.1,5.8' },
        {
          d: 'M18.9,16.1l2.7-2.7c1.9,0.7,4.2,0.4,5.7-1.2c1.5-1.5,1.9-3.8,1.2-5.7l-2.6,2.6l-2.4-0.6l-0.6-2.4l2.6-2.6c-1.9-0.7-4.2-0.4-5.7,1.2c-1.5,1.5-1.9,3.8-1.2,5.7l-2.7,2.7',
        },
        {
          d: 'M12.7,16.3l-2.3,2.3c-1.9-0.7-4.2-0.4-5.7,1.2c-1.5,1.5-1.9,3.8-1.2,5.7l2.6-2.6l2.4,0.6l0.6,2.4l-2.6,2.6c1.9,0.7,4.2,0.4,5.7-1.2c1.5-1.5,1.9-3.8,1.2-5.7l2.4-2.4',
        },
      ],
    },
    shell: {
      box: '0 0 16 16',
      width: 1,
      shapes: [
        { d: 'M3 4L7 8L3 12' },
        { d: 'M9 12H13' },
      ],
    },
    code: {
      box: '0 0 16 16',
      width: 1,
      shapes: [
        { d: 'M6.27612 1.5L4.52612 14.5' },
        { d: 'M11.4739 1.5L9.72388 14.5' },
        { d: 'M2.39868 5.5H14.0681' },
        { d: 'M1.93188 10.5H13.6013' },
      ],
    },
    globe: {
      box: '0 0 16 16',
      width: 1,
      shapes: [
        {
          d: 'M7.99986 14.0887C11.3626 14.0887 14.0886 11.3627 14.0886 7.99998C14.0886 4.63727 11.3626 1.91125 7.99986 1.91125C4.63715 1.91125 1.91113 4.63727 1.91113 7.99998C1.91113 11.3627 4.63715 14.0887 7.99986 14.0887Z',
        },
        { d: 'M2.34619 8H13.6538', cap: 'square' },
        {
          d: 'M7.99976 14.0889C9.23509 14.0889 10.1743 11.3629 10.1743 8.00006C10.1743 4.63739 9.23509 1.91138 7.99976 1.91138',
        },
        {
          d: 'M7.99973 14.0889C6.76445 14.0889 5.8252 11.3629 5.8252 8.00006C5.8252 4.63739 5.76445 1.91138 7.99973 1.91138',
        },
      ],
    },
    memory: {
      box: '0 0 24 24',
      width: 1.5,
      shapes: [
        { d: 'M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2Z' },
        { d: 'M17 21v-8H7v8' },
        { d: 'M7 3v5h8' },
      ],
    },
    image: {
      box: '0 0 24 24',
      width: 1.5,
      shapes: [
        { d: 'M4 3h16a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Z' },
        { d: 'M9 11a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z' },
        { d: 'M21 15l-3.1-3.1a2 2 0 0 0-2.8 0L6 21' },
      ],
    },
    fileplus: {
      box: '0 0 24 24',
      width: 1.5,
      shapes: [
        { d: 'M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z' },
        { d: 'M14 2v4a2 2 0 0 0 2 2h4' },
        { d: 'M9 15h6' },
        { d: 'M12 18v-6' },
      ],
    },
    gear: {
      box: '0 0 24 24',
      width: 1.5,
      shapes: [
        {
          d: 'M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2Z',
        },
        { d: 'M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z' },
      ],
    },
    search: {
      box: '0 0 16 16',
      width: 1,
      shapes: [
        {
          d: 'M6.58727 11.8586C9.55061 11.8586 11.9529 9.45637 11.9529 6.49304C11.9529 3.5297 9.55061 1.12744 6.58727 1.12744C3.62394 1.12744 1.22168 3.5297 1.22168 6.49304C1.22168 9.45637 3.62394 11.8586 6.58727 11.8586Z',
        },
        { d: 'M10.2991 10.3933L14.7783 14.8725' },
      ],
    },
  };

  function svgIcon(name, size = 18) {
    const spec = ICONS[name];
    if (!spec) return null;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', spec.box);
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', String(spec.width ?? 1));
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    svg.style.verticalAlign = 'middle';
    svg.style.marginRight = '3px';
    svg.style.flex = '0 0 auto';
    // The app styles chat SVGs globally (size and fill). Inline !important is
    // the only reliable way to keep these small, outlined and monochrome.
    for (const [property, value] of [
      ['width', `${size}px`],
      ['height', `${size}px`],
      ['min-width', `${size}px`],
      ['min-height', `${size}px`],
      ['max-width', `${size}px`],
      ['max-height', `${size}px`],
      ['fill', 'none'],
      ['stroke', 'currentColor'],
      ['stroke-width', String(spec.width ?? 1)],
      ['stroke-linecap', 'round'],
      ['stroke-linejoin', 'round'],
    ]) {
      svg.style.setProperty(property, value, 'important');
    }
    for (const shape of spec.shapes) {
      const node = document.createElementNS('http://www.w3.org/2000/svg', shape.tag || 'path');
      if (shape.d) node.setAttribute('d', shape.d);
      if (shape.points) node.setAttribute('points', shape.points);
      node.style.setProperty('fill', shape.fill ? 'currentColor' : 'none', 'important');
      node.style.setProperty('stroke', shape.fill ? 'none' : 'currentColor', 'important');
      if (!shape.fill) {
        node.style.setProperty('stroke-width', String(spec.width ?? 1), 'important');
        node.style.setProperty('stroke-linecap', shape.cap || 'round', 'important');
        node.style.setProperty('stroke-linejoin', 'round', 'important');
      }
      svg.append(node);
    }
    return svg;
  }

  function iconSegment(name, count, label) {
    const wrap = document.createElement('span');
    wrap.style.display = 'inline-flex';
    wrap.style.alignItems = 'center';
    wrap.style.verticalAlign = 'middle';
    wrap.title = `${count} ${label}`;
    const icon = svgIcon(name, settings.icon);
    if (icon) wrap.append(icon);
    wrap.append(String(count));
    return wrap;
  }

  function segment(text, className) {
    const span = document.createElement('span');
    span.textContent = text;
    if (className) span.className = className;
    return span;
  }

  function tooltip(stats) {
    const tokens = stats.tokens || {};
    const lines = [
      `Turn ${fmtDuration(stats.durationMs)} · ${plural(stats.steps, 'model step', 'model steps')}`,
      `Tokens: ${fmtCompact(tokens.generated)} generated (out ${fmtCompact(tokens.output)}, reasoning ${fmtCompact(tokens.reasoning)}) · ${fmtCompact(tokens.input)} input · ${fmtCompact(tokens.cacheRead)} cache read`,
      `Tokens all: ${fmtCompact(tokens.total)}`,
      `Tools: ${plural(stats.tools, 'call', 'calls')} · ${plural(stats.commands, 'command', 'commands')} · ${plural(stats.scripts, 'code run', 'code runs')} · ${plural(stats.web, 'web call', 'web calls')} · ${plural(stats.memory, 'memory call', 'memory calls')} · ${plural(stats.images, 'image', 'images')} · ${plural(stats.reads, 'read', 'reads')} · ${plural(stats.searches, 'search', 'searches')}`,
      `Words: ${stats.words}`,
      `Files: ${plural(stats.changedFiles, 'changed file', 'changed files')} · +${stats.additions} -${stats.deletions} · read ${stats.readLines} lines in ${plural(stats.readFiles, 'file', 'files')}`,
    ];
    if (stats.thinking) lines.push(`Thinking: ${plural(stats.thinking, 'block', 'blocks')}`);
    if (stats.failed) lines.push(`Failed tools: ${stats.failed}`);
    if (stats.cost) lines.push(`Cost: $${Number(stats.cost).toFixed(6)}`);
    if (stats.model) lines.push(`Model: ${stats.model}`);
    return lines.join('\n');
  }

  function fill(span, stats) {
    span.textContent = '';
    const parts = [];
    const show = settings.show;
    if (show.duration) {
      const duration = segment(fmtDuration(stats.durationMs), 'och-time');
      if (stats.live) duration.classList.add('och-live');
      parts.push(duration);
    }
    const generated = Number(stats.tokens?.generated) || 0;
    if (show.tokens && generated) parts.push(segment(fmtCompact(generated)));
    if (show.words && stats.words) {
      parts.push(segment(`${fmtCompact(stats.words)} ${stats.words === 1 ? 'word' : 'words'}`));
    }
    if (show.steps && stats.steps) parts.push(iconSegment('foot', stats.steps, 'model steps'));
    if (show.thinking && stats.thinking) parts.push(iconSegment('think', stats.thinking, 'thinking blocks'));
    if (show.tools && stats.tools) parts.push(iconSegment('tools', stats.tools, 'tool calls'));
    if (show.code && stats.scripts) parts.push(iconSegment('code', stats.scripts, 'code runs'));
    if (show.web && stats.web) parts.push(iconSegment('globe', stats.web, 'web calls'));
    if (show.memory && stats.memory) parts.push(iconSegment('memory', stats.memory, 'memory calls'));
    if (show.images && stats.images) parts.push(iconSegment('image', stats.images, 'images'));
    if (show.searches && stats.searches) parts.push(iconSegment('search', stats.searches, 'searches'));
    if (show.created && stats.created) parts.push(iconSegment('fileplus', stats.created, 'created files'));
    if (show.diff && (stats.additions || stats.deletions)) {
      // Keep +A and -B as one segment: the row separator must not split them.
      const diff = document.createElement('span');
      diff.append(segment(`+${stats.additions || 0}`, 'och-add'));
      diff.append(' ');
      diff.append(segment(`-${stats.deletions || 0}`, 'och-del'));
      parts.push(diff);
    }
    if (show.read && stats.readLines) {
      parts.push(
        segment(
          `read ${plural(stats.readLines, 'line', 'lines')} in ${plural(stats.readFiles || 0, 'file', 'files')}`,
        ),
      );
    } else if (show.read && stats.readFiles) {
      parts.push(segment(`read ${plural(stats.readFiles, 'file', 'files')}`));
    }
    if (show.failed && stats.failed) {
      parts.push(segment(plural(stats.failed, 'failed', 'failed'), 'och-fail'));
    }
    if (parts.length === 0) parts.push(segment('Activity'));

    parts.forEach((part, index) => {
      if (index > 0) span.append(' · ');
      span.append(part);
    });
    span.title = tooltip(stats);
    span.setAttribute('data-och-stats-at', String(generatedAt));
    span.setAttribute('data-och-turn-id', stats.turnID || '');
    span.setAttribute('data-och-settings', JSON.stringify(settings));
  }

  function hideNative(button, keep) {
    for (const child of button.children) {
      if (child === keep) continue;
      if (child.getAttribute('data-och-native-hidden') === '1') {
        // React may restore the inline style on a re-render; keep it hidden.
        child.style.display = 'none';
        continue;
      }
      if (!child.textContent.trim()) {
        // Hide the native activity/type icon as well: the line starts with time.
        if (child.querySelector('svg')) {
          child.style.display = 'none';
          child.setAttribute('data-och-native-hidden', '1');
        }
        continue;
      }
      if (child.querySelector('svg')) continue;
      child.style.display = 'none';
      child.setAttribute('data-och-native-hidden', '1');
    }
  }

  function restoreNative(button) {
    for (const child of button.querySelectorAll('[data-och-native-hidden="1"]')) {
      child.style.display = '';
      child.removeAttribute('data-och-native-hidden');
    }
  }

  let settingsPanel = null;
  let settingsAnchor = null;
  let outsideSettings = null;
  let escapeSettings = null;

  function closeSettings() {
    if (settingsPanel) settingsPanel.remove();
    settingsPanel = null;
    if (settingsAnchor) {
      settingsAnchor.setAttribute('aria-expanded', 'false');
      settingsAnchor.style.setProperty('opacity', '.25', 'important');
    }
    settingsAnchor = null;
    if (outsideSettings) document.removeEventListener('pointerdown', outsideSettings, true);
    if (escapeSettings) document.removeEventListener('keydown', escapeSettings, true);
    outsideSettings = null;
    escapeSettings = null;
  }

  function openSettings(anchor) {
    if (settingsPanel && settingsAnchor === anchor) {
      closeSettings();
      return;
    }
    closeSettings();
    settingsAnchor = anchor;
    anchor.setAttribute('aria-expanded', 'true');
    anchor.style.setProperty('opacity', '1', 'important');

    const panel = document.createElement('div');
    panel.className = 'och-turn-settings-panel';
    panel.addEventListener('pointerdown', (event) => event.stopPropagation());

    const head = document.createElement('div');
    head.className = 'och-set-head';
    const title = document.createElement('span');
    title.textContent = 'Turn stats';
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'och-set-close';
    close.textContent = '×';
    close.title = 'Close';
    close.addEventListener('click', closeSettings);
    head.append(title, close);

    const showLabel = document.createElement('div');
    showLabel.className = 'och-set-label';
    showLabel.textContent = 'Show';
    const grid = document.createElement('div');
    grid.className = 'och-set-grid';
    for (const [key, label] of SHOW_FIELDS) {
      const row = document.createElement('label');
      row.className = 'och-set-check';
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = settings.show[key] !== false;
      input.addEventListener('change', () => {
        settings.show[key] = input.checked;
        saveSettings();
        ensureAll();
      });
      const text = document.createElement('span');
      text.textContent = label;
      row.append(input, text);
      grid.append(row);
    }

    const sizeLabel = document.createElement('div');
    sizeLabel.className = 'och-set-label';
    sizeLabel.textContent = 'Sizes';
    const ranges = document.createElement('div');
    for (const [key, label, min, max] of [
      ['font', 'Font', 12, 22],
      ['timeFont', 'Time', 14, 26],
      ['icon', 'Icons', 12, 24],
    ]) {
      const row = document.createElement('label');
      row.className = 'och-set-range';
      const text = document.createElement('span');
      text.textContent = label;
      const input = document.createElement('input');
      input.type = 'range';
      input.min = String(min);
      input.max = String(max);
      input.step = '1';
      input.value = String(settings[key]);
      const output = document.createElement('output');
      output.textContent = String(settings[key]);
      input.addEventListener('input', () => {
        const value = Number(input.value) || settings[key];
        settings[key] = value;
        output.textContent = String(value);
        applySettingsVars();
        saveSettings();
        ensureAll();
      });
      row.append(text, input, output);
      ranges.append(row);
    }

    const reset = document.createElement('button');
    reset.type = 'button';
    reset.className = 'och-set-reset';
    reset.textContent = 'Reset defaults';
    reset.addEventListener('click', () => {
      settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
      applySettingsVars();
      saveSettings();
      ensureAll();
      closeSettings();
    });

    panel.append(head, showLabel, grid, sizeLabel, ranges, reset);
    document.body.append(panel);
    settingsPanel = panel;

    const rect = anchor.getBoundingClientRect();
    const width = panel.offsetWidth || 286;
    const height = panel.offsetHeight || 340;
    panel.style.left = `${Math.max(8, Math.min(window.innerWidth - width - 8, rect.right - width))}px`;
    panel.style.top = `${Math.min(window.innerHeight - height - 8, rect.bottom + 6)}px`;

    outsideSettings = (event) => {
      if (!settingsPanel) return;
      if (settingsPanel.contains(event.target) || settingsAnchor?.contains(event.target)) return;
      closeSettings();
    };
    escapeSettings = (event) => {
      if (event.key === 'Escape') closeSettings();
    };
    document.addEventListener('pointerdown', outsideSettings, true);
    document.addEventListener('keydown', escapeSettings, true);
  }

  function ensureSettingsButton(wrap) {
    let gear = wrap.querySelector(':scope > .och-turn-settings');
    if (!gear) {
      gear = document.createElement('span');
      gear.className = 'och-turn-settings';
      gear.title = 'Turn stats settings';
      gear.setAttribute('role', 'button');
      gear.setAttribute('tabindex', '0');
      gear.setAttribute('aria-label', 'Turn stats settings');
      gear.setAttribute('aria-expanded', 'false');
      // Inline !important: the app styles every [role=button] as a 36px control.
      for (const [property, value] of Object.entries({
        display: 'inline-flex',
        width: '24px',
        height: '24px',
        'min-width': '24px',
        'min-height': '24px',
        'max-width': '24px',
        'max-height': '24px',
        padding: '0',
        border: '0',
        opacity: '.25',
        'line-height': '1',
        'font-size': '14px',
        position: 'static',
        flex: '0 0 auto',
      })) {
        gear.style.setProperty(property, value, 'important');
      }
      const icon = svgIcon('gear', 15);
      if (icon) {
        icon.style.marginRight = '0';
        gear.append(icon);
      }
      const hover = (value) => gear.style.setProperty('opacity', value, 'important');
      gear.addEventListener('mouseenter', () => hover('1'));
      gear.addEventListener('mouseleave', () => {
        if (gear.getAttribute('aria-expanded') !== 'true') hover('.25');
      });
      gear.addEventListener('focus', () => hover('1'));
      gear.addEventListener('blur', () => {
        if (gear.getAttribute('aria-expanded') !== 'true') hover('.25');
      });
      gear.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        openSettings(gear);
      });
      gear.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        event.stopPropagation();
        openSettings(gear);
      });
      wrap.append(gear);
    }
    if (settingsPanel && settingsAnchor === gear) {
      gear.setAttribute('aria-expanded', 'true');
      gear.style.setProperty('opacity', '1', 'important');
    }
  }

  function alignWrap(row, wrap) {
    const section = row.closest('section[data-turn-id]');
    const paragraph = section?.querySelector('p');
    if (!paragraph) return;
    const wrapRect = wrap.getBoundingClientRect();
    const paragraphRect = paragraph.getBoundingClientRect();
    if (!wrapRect.width || !paragraphRect.width) return;
    const delta = Math.round(paragraphRect.left - wrapRect.left);
    if (Math.abs(delta) >= 1) wrap.style.marginLeft = `${delta}px`;
  }

  function ensureAll() {
    const rows = document.querySelectorAll(ROW_SELECTOR);
    let applied = 0;
    for (const row of rows) {
      const key = row.getAttribute('data-row-key') || '';
      if (!key.startsWith('fold:')) continue;
      const rowTurn = key.slice(5);
      const turnId = turns[rowTurn] ? rowTurn : aliases[rowTurn];
      const stats = turnId ? turns[turnId] : null;
      const button = row.querySelector('button');
      if (!button) continue;
      let wrap = button.querySelector(':scope > .och-turn-stats-wrap');

      if (!stats) {
        if (wrap) {
          const gear = wrap.querySelector(':scope > .och-turn-settings');
          if (gear && settingsAnchor === gear) closeSettings();
          wrap.remove();
        }
        restoreNative(button);
        continue;
      }

      if (!wrap) {
        wrap = document.createElement('span');
        wrap.className = 'och-turn-stats-wrap';
        const icon = button.firstElementChild;
        if (icon) button.insertBefore(wrap, icon.nextSibling);
        else button.append(wrap);
      }
      let span = wrap.querySelector(`:scope > .${SPAN_CLASS}`);
      if (!span) {
        span = document.createElement('span');
        span.className = SPAN_CLASS;
        wrap.prepend(span);
      }
      hideNative(button, wrap);
      if (
        span.getAttribute('data-och-stats-at') !== String(generatedAt) ||
        span.getAttribute('data-och-turn-id') !== turnId ||
        span.getAttribute('data-och-settings') !== JSON.stringify(settings)
      ) {
        fill(span, { ...stats, turnID: turnId });
      }
      ensureSettingsButton(wrap);
      alignWrap(row, wrap);
      applied += 1;
    }
    window.__ochChatTurns = {
      mounted: true,
      turns: Object.keys(turns).length,
      applied,
      at: Date.now(),
      error: window.__ochChatTurns?.error ?? null,
    };
  }

  function schedule() {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      ensureAll();
    });
  }

  async function load(force) {
    if (loading) return;
    if (!force && Date.now() - fetchedAt < REFRESH_MS - 5000) return;
    loading = true;
    try {
      const response = await fetch(`${STATS_URL}?t=${Date.now()}`, { cache: 'no-store' });
      if (!response.ok) {
        if (response.status === 404) {
          turns = {};
          aliases = {};
          generatedAt = 0;
          window.__ochChatTurns.error = 'stats file missing';
          ensureAll();
        }
        return;
      }
      const payload = await response.json();
      turns = payload.turns || {};
      aliases = payload.aliases || {};
      generatedAt = Number(payload.generatedAt) || Date.now();
      fetchedAt = Date.now();
      window.__ochChatTurns.error = null;
      ensureAll();
    } catch (error) {
      window.__ochChatTurns.error = error instanceof Error ? error.message : String(error);
    } finally {
      loading = false;
    }
  }

  function start() {
    load(true);
    setInterval(() => load(false), REFRESH_MS);
    observer = new MutationObserver(schedule);
    observer.observe(document.body, { childList: true, subtree: true });
    window.addEventListener('resize', schedule);
    schedule();
  }

  if (document.body) start();
  else document.addEventListener('DOMContentLoaded', start, { once: true });
})();
