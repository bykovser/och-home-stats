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
  // The scheduled collector rewrites the snapshot every minute; polling at the
  // same rate keeps tokens and steps close to live.
  const REFRESH_MS = 60_000;

  const SETTINGS_KEY = 'och-turn-stats-settings-v2';
  const SHOW_FIELDS = [
    ['duration', 'Time'],
    ['steps', 'Steps'],
    ['thinking', 'Thinking'],
    ['words', 'Words'],
    ['compactions', 'Compactions'],
    ['tokens', 'Tokens'],
    ['tools', 'Tools'],
    ['code', 'Code'],
    ['web', 'Web'],
    ['memory', 'Memory'],
    ['images', 'Images'],
    ['vision', 'Vision'],
    ['searches', 'Search'],
    ['created', 'Created'],
    ['diff', 'Diff'],
    ['read', 'Read'],
    ['failed', 'Failed'],
  ];
  const DEFAULT_SHOW = Object.fromEntries(SHOW_FIELDS.map(([key]) => [key, true]));
  const DEFAULT_SETTINGS = {
    show: { ...DEFAULT_SHOW },
    font: 15,
    timeFont: 17,
    icon: 16,
    thumbHeight: 54,
    keepThumbs: false,
    thumbDays: 30,
  };

  // Sample numbers for the settings preview: every counter is non-zero, so the
  // panel shows each segment type that is switched on.
  const PREVIEW_STATS = {
    turnID: 'preview',
    live: false,
    durationMs: 182000,
    words: 1240,
    steps: 12,
    thinking: 5,
    compactions: 1,
    compactionWords: 980,
    compactionTokens: 3651,
    tools: 18,
    commands: 3,
    scripts: 2,
    web: 1,
    memory: 1,
    images: 1,
    vision: 1,
    searches: 3,
    created: 1,
    additions: 42,
    deletions: 7,
    readLines: 115,
    readFiles: 3,
    changedFiles: 2,
    failed: 1,
    cost: 0.031,
    model: 'preview',
    tokens: {
      input: 24000,
      output: 21000,
      reasoning: 2000,
      generated: 23000,
      total: 47000,
      cacheRead: 12000,
    },
  };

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

  // --- Live per-turn stats from the app's own message API -------------------
  // The collector snapshot lags by a minute and carries the whole history. The
  // app already exposes the session messages at /api/session/<id>/message, so
  // the line can be built from what the window is showing, in any window that
  // knows its session id (the main chat, a dragged-out tab, mini-chat).
  const CLIENT_PAGE_SIZE = 200;
  const CLIENT_LIVE_PAGE_SIZE = 20;
  const CLIENT_MAX_PAGES = 5;
  const CLIENT_LIVE_REFRESH_MS = 3_000;
  const CLIENT_LIVE_TICK_MS = 1_000;
  const CLIENT_IDLE_REFRESH_MS = 30_000;
  const CLIENT_LIVE_WINDOW_MS = 15 * 60_000;
  const CLIENT_IMAGE_RE = /\.(?:jpe?g|png|webp|gif|avif|bmp)$/i;

  const client = {
    sessionID: '',
    messages: new Map(),
    parts: new Map(),
    turns: new Map(),
    aliases: new Map(),
    missing: new Set(),
    cursor: null,
    pages: 0,
    loading: false,
    requestedAt: 0,
    loadedAt: 0,
    error: '',
  };

  const clientNum = (value) => {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
  };

  function currentSessionID() {
    try {
      const params = new URL(location.href).searchParams;
      const id = params.get('session') || params.get('sessionId') || '';
      return /^ses[\w-]+$/.test(id) ? id : '';
    } catch {
      return '';
    }
  }

  function resetClient(sessionID) {
    client.sessionID = sessionID;
    client.messages = new Map();
    client.parts = new Map();
    client.turns = new Map();
    client.aliases = new Map();
    client.missing = new Set();
    client.cursor = null;
    client.pages = 0;
    client.loadedAt = 0;
    client.requestedAt = 0;
    client.error = '';
  }

  function clientWordCount(text) {
    if (typeof text !== 'string') return 0;
    const trimmed = text.trim();
    return trimmed ? trimmed.split(/\s+/).length : 0;
  }

  function clientLineCount(text) {
    if (typeof text !== 'string' || text.length === 0) return 0;
    const lines = text.split(/\r?\n/);
    if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
    return lines.length;
  }

  function clientPathKey(value) {
    return String(value || '')
      .replace(/\\/g, '/')
      .replace(/\/+$/, '')
      .toLowerCase();
  }

  function clientFilePath(input) {
    return input?.path ?? input?.filePath ?? input?.file_path ?? input?.file ?? '';
  }

  const CLIENT_SHELL_SEARCH = /^(rg|ripgrep|grep|egrep|fgrep|findstr|select-string|fd|ag|ack)(\.exe)?$/;
  const CLIENT_SHELL_READ = /^(cat|type|get-content|gc|head|tail|less|more|bat)(\.exe)?$/;
  const CLIENT_SHELL_WRITE =
    /^(set-content|add-content|out-file|tee|new-item|copy-item|move-item|remove-item|del|erase|rm|mkdir|md|ren|rename-item)(\.exe)?$/;

  function classifyClientShell(stats, command) {
    if (typeof command !== 'string' || !command.trim()) return;
    const segments = command.split(/&&|\|\||[;|\n]/).slice(0, 40);
    for (const raw of segments) {
      let seg = raw.trim();
      if (!seg) continue;
      seg = seg.replace(/^(?:powershell(?:\.exe)?|pwsh|cmd(?:\.exe)?|bash|sh)\b\s*(?:[-/]\S+\s+)*["']?/i, '');
      seg = seg.replace(/["']$/, '');
      seg = seg.replace(/^\(|\)$/g, '').trim();
      if (!seg) continue;
      if (/^git\s+(?:grep|ls-files)\b/i.test(seg) || /^(?:rg|grep|findstr|select-string)\b/i.test(seg)) {
        stats.shellSearches += 1;
        continue;
      }
      const first = seg.split(/\s+/)[0].replace(/^["']|["']$/g, '').toLowerCase();
      const base = first.split(/[\\/]/).pop() || '';
      if (CLIENT_SHELL_SEARCH.test(base)) stats.shellSearches += 1;
      else if (CLIENT_SHELL_READ.test(base)) stats.shellReads += 1;
      else if (CLIENT_SHELL_WRITE.test(base)) stats.shellWrites += 1;
      if (/(^|[^<])>{1,2}\s*\S/.test(seg) && !/2>&1/.test(seg)) stats.shellWrites += 1;
    }
  }

  function classifyClientTool(stats, name, nested = false) {
    const tool = String(name || '').toLowerCase();
    if (tool === 'shell' || tool === 'bash') stats.commands += 1;
    if (!nested && (tool === 'execute' || tool === 'run_code')) stats.scripts += 1;
    if (
      tool.startsWith('sharedmem_') ||
      tool.startsWith('brain_') ||
      tool.includes('knowledge') ||
      tool.startsWith('openchamber_memory') ||
      tool.startsWith('memory_')
    ) {
      stats.memory += 1;
    }
    if (tool.startsWith('clover') || tool === 'generate_image' || tool === 'generate_video' || tool === 'openchamber_image') {
      stats.images += 1;
    }
    if (tool.includes('image_analysis') || tool === 'vision' || tool === 'analyze_image') stats.vision += 1;
    if (tool === 'webfetch' || tool === 'web_search' || tool === 'web_search_ddg' || tool === 'web_fetch_ts' || tool === 'ds_search') {
      stats.web += 1;
    }
    if (tool === 'grep' || tool === 'glob') stats.searches += 1;
    if (tool === 'subagent') stats.subagents += 1;
  }

  function applyClientPart(stats, part, changed, readFiles) {
    if (!part || typeof part !== 'object') return;
    if (part.type === 'reasoning') stats.thinking += 1;
    if (part.type === 'text' || part.type === 'reasoning') {
      stats.words += clientWordCount(part.text);
    }
    if (part.type !== 'tool') return;
    const name = String(part.name || part.tool || '');
    const state = part.state || {};
    const input = state.input || {};
    const ok = state.status === 'completed';
    stats.tools += 1;
    if (state.status === 'error') stats.failed += 1;

    classifyClientTool(stats, name);
    if ((name === 'shell' || name === 'bash') && typeof input.command === 'string') {
      classifyClientShell(stats, input.command);
    }
    if (name === 'execute' || name === 'run_code') {
      const calls = Array.isArray(state.metadata?.toolCalls) ? state.metadata.toolCalls : [];
      for (const call of calls) classifyClientTool(stats, call?.tool, true);
    }
    if (name === 'write' && ok) {
      stats.created += 1;
      const key = clientPathKey(clientFilePath(input));
      if (key) {
        changed.add(key);
        stats.additions += clientLineCount(input.content);
      }
    } else if (name === 'edit' && ok) {
      const key = clientPathKey(clientFilePath(input));
      if (key) changed.add(key);
      const patch = Array.isArray(state.metadata?.files)
        ? state.metadata.files.find((file) => typeof file?.patch === 'string')?.patch
        : '';
      if (patch) {
        for (const line of patch.split(/\r?\n/)) {
          if (line.startsWith('+') && !line.startsWith('+++')) stats.additions += 1;
          else if (line.startsWith('-') && !line.startsWith('---')) stats.deletions += 1;
        }
      } else {
        stats.additions += clientLineCount(input.newString);
        stats.deletions += clientLineCount(input.oldString);
      }
    } else if ((name === 'patch' || name === 'apply_patch') && ok) {
      const text = String(input.patchText || input.patch || input.diff || '');
      if (text) {
        for (const line of text.split(/\r?\n/)) {
          if (line.startsWith('*** Update File:') || line.startsWith('*** Add File:')) {
            const key = clientPathKey(line.replace(/^\*\*\* (?:Update|Add) File:\s*/, ''));
            if (key) changed.add(key);
          } else if (line.startsWith('+') && !line.startsWith('+++')) {
            stats.additions += 1;
          } else if (line.startsWith('-') && !line.startsWith('---')) {
            stats.deletions += 1;
          }
        }
      }
    }

    if (name === 'read') {
      stats.reads += 1;
      const key = clientPathKey(clientFilePath(input));
      if (key) readFiles.add(key);
      if (ok && CLIENT_IMAGE_RE.test(String(clientFilePath(input) || ''))) stats.vision += 1;
      if (ok) {
        const text = state.content;
        const lines = Array.isArray(text)
          ? text.reduce((sum, block) => sum + clientLineCount(block?.text), 0)
          : clientLineCount(text);
        stats.readLines += lines;
      }
    }
  }

  function emptyClientStats(turn) {
    return {
      sessionID: turn.sessionID,
      start: clientNum(turn.start),
      end: 0,
      durationMs: 0,
      live: false,
      steps: 0,
      tokens: { input: 0, output: 0, reasoning: 0, generated: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      cost: 0,
      tools: 0,
      commands: 0,
      scripts: 0,
      created: 0,
      changedFiles: 0,
      additions: 0,
      deletions: 0,
      reads: 0,
      readFiles: 0,
      readLines: 0,
      searches: 0,
      web: 0,
      memory: 0,
      images: 0,
      vision: 0,
      compactions: 0,
      compactionWords: 0,
      compactionTokens: 0,
      shellSearches: 0,
      shellReads: 0,
      shellWrites: 0,
      words: 0,
      thinking: 0,
      failed: 0,
      subagents: 0,
      model: '',
    };
  }

  function finalizeClientTurn(turn) {
    const stats = emptyClientStats(turn);
    stats.compactions = clientNum(turn.compactions);
    stats.compactionWords = clientNum(turn.compactionWords);
    stats.compactionTokens = clientNum(turn.compactionTokens);
    const changed = new Set();
    const readFiles = new Set();
    let completed = 0;
    let streamed = 0;

    for (const msg of turn.assistants) {
      stats.steps += 1;
      const finished = clientNum(msg.time?.completed);
      const streamedAt = clientNum(msg.time?.streamed);
      if (finished) completed = Math.max(completed, finished);
      if (streamedAt) streamed = Math.max(streamed, streamedAt);
      const model = msg.model;
      if (model && typeof model === 'object') {
        stats.model = `${model.providerID || model.provider || '?'}/${model.id || model.modelID || '?'}${
          model.variant && model.variant !== 'default' ? `#${model.variant}` : ''
        }`;
      }
      stats.cost += clientNum(msg.cost);
      stats.tokens.input += clientNum(msg.tokens?.input);
      stats.tokens.output += clientNum(msg.tokens?.output);
      stats.tokens.reasoning += clientNum(msg.tokens?.reasoning);
      stats.tokens.cacheRead += clientNum(msg.tokens?.cache?.read ?? msg.tokens?.cacheRead);
      stats.tokens.cacheWrite += clientNum(msg.tokens?.cache?.write ?? msg.tokens?.cacheWrite);

      if (Array.isArray(msg.content)) {
        for (const part of msg.content) applyClientPart(stats, part, changed, readFiles);
      }
    }

    stats.tokens.generated = stats.tokens.output + stats.tokens.reasoning;
    stats.tokens.total = stats.tokens.input + stats.tokens.generated;
    stats.changedFiles = changed.size;
    stats.readFiles = readFiles.size;
    stats.searches += stats.shellSearches;

    const last = turn.assistants[turn.assistants.length - 1];
    const lastCompleted = clientNum(last?.time?.completed);
    const lastStreamed = clientNum(last?.time?.streamed);
    stats.start = Math.max(0, stats.start);
    const endedAt = Math.max(completed, streamed, lastCompleted, lastStreamed);
    stats.live = lastCompleted === 0 && Date.now() - stats.start < CLIENT_LIVE_WINDOW_MS;
    stats.end = stats.live ? Date.now() : endedAt || stats.start;
    stats.durationMs = Math.max(0, stats.end - stats.start);
    return stats;
  }

  function rebuildClientTurns() {
    const sorted = [...client.messages.values()].sort(
      (a, b) => clientNum(a.time?.created) - clientNum(b.time?.created),
    );
    const turnsByID = new Map();
    client.aliases = new Map();
    let current = null;
    const startTurn = (msg) => ({
      id: msg.id,
      sessionID: client.sessionID,
      start: clientNum(msg.time?.created),
      assistants: [],
      compactions: 0,
      compactionWords: 0,
      compactionTokens: 0,
    });
    for (const msg of sorted) {
      const type = String(msg.type || msg.role || '');
      if (type === 'user') {
        current = startTurn(msg);
        continue;
      }
      if (type === 'compaction') {
        if (current) {
          current.compactions += 1;
          current.compactionWords += clientWordCount(msg.summary);
          const tokens = msg.tokens || {};
          current.compactionTokens += clientNum(tokens.output) + clientNum(tokens.reasoning);
        }
        continue;
      }
      if (type !== 'assistant') continue;
      if (!current) current = startTurn(msg);
      current.assistants.push(msg);
      turnsByID.set(current.id, current);
    }

    const finalTurns = new Map();
    for (const turn of turnsByID.values()) {
      if (!turn.assistants.length) continue;
      finalTurns.set(turn.id, finalizeClientTurn(turn));
      for (const assistant of turn.assistants) client.aliases.set(assistant.id, turn.id);
    }
    client.turns = finalTurns;
  }

  function mergeClientMessages(items) {
    for (const item of items) {
      if (!item || typeof item.id !== 'string') continue;
      client.messages.set(item.id, item);
      if (Array.isArray(item.content)) {
        for (const part of item.content) {
          if (part && typeof part.id === 'string') client.parts.set(part.id, part);
        }
      }
    }
    rebuildClientTurns();
  }

  function fullPartFor(part) {
    if (!part || typeof part !== 'object') return null;
    const full = typeof part.id === 'string' ? client.parts.get(part.id) : null;
    if (full) {
      const state = full.state || {};
      if (typeof state.output === 'string' || state.content != null) return full;
    }
    return part;
  }

  function clientTurnFor(id) {
    if (!id) return null;
    if (client.turns.has(id)) return client.turns.get(id);
    const turnID = client.aliases.get(id);
    return turnID ? client.turns.get(turnID) || null : null;
  }

  function pendingClientTurns() {
    const pending = [];
    for (const row of document.querySelectorAll(ROW_SELECTOR)) {
      const key = row.getAttribute('data-row-key') || '';
      if (!key.startsWith('fold:')) continue;
      const id = key.slice(5);
      if (client.missing.has(id)) continue;
      if (clientTurnFor(id)) continue;
      if (client.aliases.has(id)) continue;
      pending.push(id);
    }
    return pending;
  }

  function hasLiveClientTurn() {
    for (const stats of client.turns.values()) {
      if (stats.live) return true;
    }
    return false;
  }

  async function fetchClientPage(sessionID, cursor, limit = CLIENT_PAGE_SIZE) {
    const params = new URLSearchParams({ limit: String(limit) });
    if (cursor) params.set('cursor', cursor);
    else params.set('order', 'desc');
    const response = await fetch(`/api/session/${encodeURIComponent(sessionID)}/message?${params.toString()}`, {
      credentials: 'same-origin',
      cache: 'no-store',
    });
    if (!response.ok) throw new Error(`messages ${response.status}`);
    const data = await response.json();
    return {
      items: Array.isArray(data?.data) ? data.data : [],
      cursor: data?.cursor?.next || null,
    };
  }

  async function ensureClientStats() {
    if (client.loading) return;
    const sessionID = currentSessionID();
    if (!sessionID) return;
    if (client.sessionID !== sessionID) resetClient(sessionID);
    if (!client.loadedAt && !pendingClientTurns().length) return;

    const now = Date.now();
    const live = [...client.turns.values()].some((stats) => stats.live);
    if (client.loadedAt) {
      const wait = live ? CLIENT_LIVE_REFRESH_MS : CLIENT_IDLE_REFRESH_MS;
      if (now - client.requestedAt < wait) return;
      if (!live && !pendingClientTurns().length) return;
    }

    client.loading = true;
    client.requestedAt = now;
    let complete = false;
    try {
      // A live turn only needs its newest messages; the rest is already cached.
      const refreshLimit = client.loadedAt && live ? CLIENT_LIVE_PAGE_SIZE : CLIENT_PAGE_SIZE;
      let page = await fetchClientPage(sessionID, null, refreshLimit);
      mergeClientMessages(page.items);
      client.cursor = page.cursor;
      client.pages = 1;
      schedule();
      while (client.cursor && client.pages < CLIENT_MAX_PAGES && pendingClientTurns().length) {
        page = await fetchClientPage(sessionID, client.cursor);
        mergeClientMessages(page.items);
        client.cursor = page.cursor;
        client.pages += 1;
        schedule();
      }
      client.loadedAt = Date.now();
      client.error = '';
      complete = true;
    } catch (error) {
      client.error = error instanceof Error ? error.message : String(error);
    } finally {
      client.loading = false;
      // A row that is not in the loaded pages is either older than the cap or
      // not a turn at all; stop asking for it, or every pass walks the history.
      if (complete) {
        for (const id of pendingClientTurns()) client.missing.add(id);
      }
      schedule();
    }
  }

  let turns = {};
  let aliases = {};
  let generatedAt = 0;
  let fetchedAt = 0;
  let loading = false;
  let scanTimer = 0;
  let retryTimer = 0;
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
    .${SPAN_CLASS} > span { display: inline-block; vertical-align: middle; line-height: 1.35; }
    .${SPAN_CLASS} > .och-sep { margin: 0 4px; }
    .${SPAN_CLASS} .och-time { font-size: var(--och-turn-time, 17px); font-weight: 600; }
    .${SPAN_CLASS} .och-add { color: var(--status-success, #22c55e); }
    .${SPAN_CLASS} .och-del,
    .${SPAN_CLASS} .och-fail { color: var(--status-error, #f25a5a); }
    .${SPAN_CLASS} .och-live { opacity: .75; }
    .och-compact { display: inline-flex; align-items: center; gap: 2px; white-space: nowrap; }
    .${SPAN_CLASS} > .och-compact { display: inline-flex; align-items: center; vertical-align: middle; }
    .och-compact-detail { color: var(--muted-foreground, #9a988f); }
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
      width: min(860px, calc(100vw - 32px));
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
    .och-turn-settings-panel .och-set-preview {
      margin: 2px 0 8px;
      padding: 6px 8px;
      border: 1px solid var(--edge, #3b3b34);
      border-radius: 6px;
      background: rgba(0, 0, 0, .14);
    }
    .och-turn-settings-panel .och-set-preview .och-turn-stats {
      display: block;
      overflow-x: auto;
      overflow-y: hidden;
      white-space: nowrap;
      font-size: 11px;
      line-height: 1.45;
      scrollbar-width: thin;
    }
    .och-turn-settings-panel .och-set-preview .och-turn-stats .och-time { font-size: 13px; }
    .och-turn-settings-panel .och-set-preview .och-turn-stats svg {
      width: 12px !important;
      height: 12px !important;
    }
    .och-turn-settings-panel .och-set-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(110px, 1fr));
      grid-auto-rows: 19px;
      gap: 0 10px;
    }
    .och-turn-settings-panel .och-set-check {
      display: flex;
      align-items: center;
      gap: 5px;
      min-height: 19px;
      min-width: 0;
      font-size: 11.5px;
      cursor: pointer;
    }
    .och-turn-settings-panel .och-set-check input {
      width: 13px;
      height: 13px;
      margin: 0;
      flex: 0 0 13px;
      accent-color: var(--primary, #7fb7d9);
    }
    .och-turn-settings-panel .och-set-ranges {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
      gap: 4px 16px;
    }
    .och-turn-settings-panel .och-set-range {
      display: grid;
      grid-template-columns: 58px minmax(0, 1fr) 30px;
      align-items: center;
      gap: 6px;
      margin: 0;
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
    .och-shell-line {
      cursor: pointer;
      min-width: 0;
      overflow: hidden;
      white-space: nowrap;
      text-overflow: ellipsis;
    }
    .och-shell-line::before {
      content: '›';
      display: inline-block;
      margin-inline-end: 4px;
      color: var(--muted-foreground);
      transition: transform .15s ease;
    }
    .och-shell-line:hover::before { color: var(--foreground); }
    .och-shell-line[aria-expanded="true"]::before { transform: rotate(90deg); }
    .och-shell-line .och-shell-verb {
      color: var(--tools-title, var(--foreground));
      font-weight: 600;
    }
    .och-shell-line .och-shell-sep { color: var(--muted-foreground); opacity: .65; }
    .och-shell-line .och-shell-detail { color: var(--tools-description, var(--muted-foreground)); }
    .och-shell-more {
      display: inline-block;
      margin-inline-start: 5px;
      padding: 0 5px;
      border: 1px solid var(--border, #3b3b34);
      border-radius: 999px;
      color: var(--muted-foreground);
      font-size: .78em;
      line-height: 1.45;
      vertical-align: 1px;
    }
    .och-shell-output {
      display: inline-block;
      margin-inline-start: 5px;
      padding: 0 6px;
      border: 1px solid var(--border, #3b3b34);
      border-radius: 999px;
      background: color-mix(in srgb, var(--foreground, #e9e7de) 5%, transparent);
      color: var(--muted-foreground);
      font-size: .78em;
      font-variant-numeric: tabular-nums;
      line-height: 1.45;
      vertical-align: 1px;
    }
    .och-shell-output-text { max-height: 220px; overflow: auto; }
    .och-shell-panel {
      margin: 2px 0 8px 20px;
      padding: 2px 0 2px 12px;
      border-left: 1px solid var(--border, #3b3b34);
    }
    .och-shell-panel[hidden] { display: none; }
    .och-shell-label {
      margin-bottom: 3px;
      color: var(--muted-foreground);
      font-size: 10px;
      font-weight: 700;
      letter-spacing: .1em;
      text-transform: uppercase;
    }
    .och-shell-raw {
      margin: 0 0 7px;
      padding: 8px 9px;
      border: 1px solid var(--border, #3b3b34);
      border-radius: 6px;
      background: var(--code-background, rgba(0, 0, 0, .18));
      color: var(--code-foreground, var(--foreground));
      font-family: var(--font-mono, ui-monospace, Consolas, monospace);
      font-size: 11.5px;
      line-height: 1.55;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .och-shell-list {
      margin: 0;
      padding-inline-start: 18px;
      color: var(--tools-description, var(--muted-foreground));
      font-family: var(--font-mono, ui-monospace, Consolas, monospace);
      font-size: 11.5px;
      line-height: 1.55;
    }
    .och-shell-list li { margin: 2px 0; }
    .och-shell-list code {
      color: var(--foreground);
      font: inherit;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .och-shell-note {
      margin-top: 6px;
      color: var(--muted-foreground);
      font-size: 11px;
    }
    .och-shell-hidden-list {
      margin: 4px 0 0;
      padding-inline-start: 16px;
      color: var(--muted-foreground);
      font-family: var(--font-mono, ui-monospace, Consolas, monospace);
      font-size: 10.5px;
      line-height: 1.5;
    }
    .och-shell-hidden-list li {
      margin: 1px 0;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .och-img-thumb {
      display: flex;
      align-items: center;
      justify-content: center;
      flex: 0 0 auto;
      height: var(--och-img-height, 54px);
      width: auto;
      min-width: 44px;
      max-width: 260px;
      margin: 0 8px 0 0;
      padding: 0;
      overflow: hidden;
      border: 1px solid var(--border, #3b3b34);
      border-radius: 6px;
      background: var(--surface, transparent);
      cursor: zoom-in;
    }
    .och-img-thumb:hover,
    .och-img-thumb:focus-visible {
      border-color: var(--muted-foreground);
      outline: none;
    }
    .och-img-thumb[data-och-img-failed="1"] {
      cursor: help;
      border-style: dashed;
      opacity: .8;
    }
    .och-img-thumb[data-och-img-state="pending"] {
      border-style: dashed;
      opacity: .7;
      cursor: progress;
    }
    .och-img-thumb[data-och-img-state="pending"]::after {
      content: "img";
      font-size: 9px;
      letter-spacing: .04em;
      color: var(--muted-foreground, #9a988f);
    }
    .och-img-thumb[data-och-img-failed="1"] img { display: none; }
    .och-img-fail {
      padding: 0 4px;
      font-size: 9px;
      line-height: 1.1;
      text-align: center;
      color: var(--muted-foreground, #9a988f);
    }
    .och-img-thumb img {
      display: block;
      height: 100%;
      width: auto;
      max-width: 260px;
      object-fit: contain;
      border-radius: 5px;
      pointer-events: none;
    }
    .och-img-body {
      display: flex;
      flex-direction: column;
      gap: 1px;
      min-width: 0;
      flex: 1 1 0%;
      position: relative;
      padding-right: 22px;
    }
    .och-img-gear {
      position: absolute;
      top: 0;
      right: 0;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 18px;
      height: 18px;
      padding: 0;
      border: 0;
      border-radius: 4px;
      background: transparent;
      color: var(--muted-foreground, #9a988f);
      font-size: 12px;
      line-height: 1;
      cursor: pointer;
      opacity: .35;
    }
    .och-img-body:hover .och-img-gear,
    .och-img-gear:focus-visible,
    .och-img-gear[aria-expanded="true"] { opacity: 1; }
    .och-img-gear:hover { background: var(--interactive-hover, rgba(255,255,255,.08)); color: var(--foreground); }
    .och-img-settings {
      position: fixed;
      z-index: 10000;
      width: 232px;
      padding: 10px 12px;
      border: 1px solid var(--border, var(--edge, #3a3a34));
      border-radius: 10px;
      background: var(--surface-elevated, #24241f);
      box-shadow: 0 14px 34px rgba(0,0,0,.35);
      color: var(--foreground, #e9e7de);
      font-size: 12px;
    }
    .och-img-settings[hidden] { display: none; }
    .och-img-settings .row { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 8px; }
    .och-img-settings input[type="number"] {
      width: 72px; padding: 2px 6px; border-radius: 6px; font: inherit; font-size: 12px;
      color: var(--foreground, #e9e7de); background: var(--surface-muted, rgba(255,255,255,.06));
      border: 1px solid var(--border, var(--edge, #3a3a34));
    }
    .och-img-settings .hint { margin-top: 6px; font-size: 10px; line-height: 1.35; color: var(--muted-foreground, #9a988f); }
    .och-img-settings button {
      padding: 2px 8px; border-radius: 6px; font: inherit; font-size: 11px; cursor: pointer;
      color: var(--foreground, #e9e7de); background: var(--surface-muted, rgba(255,255,255,.06));
      border: 1px solid var(--border, var(--edge, #3a3a34));
    }
    .och-img-menu {
      position: fixed;
      z-index: 10001;
      min-width: 196px;
      padding: 4px;
      border: 1px solid var(--border, var(--edge, #3a3a34));
      border-radius: 8px;
      background: var(--surface-elevated, #24241f);
      box-shadow: 0 14px 34px rgba(0,0,0,.35);
      color: var(--foreground, #e9e7de);
      font-size: 12px;
    }
    .och-img-menu[hidden] { display: none; }
    .och-img-menu button {
      display: block; width: 100%; padding: 5px 8px; border: 0; border-radius: 5px;
      background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer;
    }
    .och-img-menu button:hover { background: var(--interactive-hover, rgba(255,255,255,.08)); }
    .och-img-menu .sep { height: 1px; margin: 4px 6px; background: var(--border, #3a3a34); }
    .och-img-title {
      font-size: 12px;
      line-height: 1.3;
      color: var(--tools-title, var(--foreground, #e9e7de));
    }
    .och-read-lines {
      margin-left: 6px;
      color: var(--muted-foreground, #9b998f);
      font-size: 11px;
      white-space: nowrap;
      font-variant-numeric: tabular-nums;
    }
    .och-img-path {
      font-size: 12px;
      line-height: 1.3;
      color: var(--muted-foreground, #9a988f);
      overflow-wrap: anywhere;
      user-select: text;
      cursor: text;
    }
    .och-img-large {
      position: relative;
      display: block;
      width: fit-content;
      max-width: min(720px, calc(100% - 24px));
      margin: 2px 0 8px 18px;
      padding: 0;
    }
    .och-img-large[hidden] { display: none; }
    .och-img-large img {
      display: block;
      width: auto;
      max-width: 100%;
      max-height: min(58vh, 560px);
      object-fit: contain;
      border: 1px solid var(--border, #3b3b34);
      border-radius: 6px;
      background: var(--surface, transparent);
      cursor: zoom-in;
    }
    .och-img-large-close {
      position: absolute;
      top: 4px;
      right: 4px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 22px;
      height: 22px;
      border: 1px solid var(--border, #3b3b34);
      border-radius: 5px;
      background: var(--surface-elevated, var(--surface, #262621));
      color: var(--foreground);
      cursor: pointer;
      font-size: 16px;
      line-height: 1;
      opacity: .75;
    }
    .och-img-large-close:hover,
    .och-img-large-close:focus-visible {
      opacity: 1;
      outline: none;
    }
    /* Fullscreen view: the picture takes its natural size when it fits the
       viewport, otherwise it shrinks to 92vw/92vh. */
    .och-img-full {
      position: fixed;
      inset: 0;
      z-index: 10002;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 16px;
      background: rgba(0, 0, 0, .82);
      cursor: zoom-out;
    }
    .och-img-full[hidden] { display: none; }
    .och-img-full img {
      display: block;
      width: auto;
      height: auto;
      max-width: 92vw;
      max-height: 92vh;
      object-fit: contain;
      border-radius: 4px;
      box-shadow: 0 18px 60px rgba(0, 0, 0, .5);
      cursor: default;
    }
    .och-img-full-close {
      position: fixed;
      top: 12px;
      right: 14px;
      width: 26px;
      height: 26px;
      background: rgba(20, 20, 18, .85);
      color: #f2f0e8;
    }
    .och-img-full-cap {
      position: fixed;
      left: 50%;
      bottom: 10px;
      transform: translateX(-50%);
      font-size: 11px;
      color: rgba(255, 255, 255, .72);
      pointer-events: none;
      white-space: nowrap;
    }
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
        {
          d: 'M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z',
        },
        {
          d: 'M12 5a3 3 0 1 1 5.997.125 4 4 0 0 1 2.526 5.77 4 4 0 0 1-.556 6.588A4 4 0 1 1 12 18Z',
        },
        { d: 'M15 13a4.5 4.5 0 0 1-3-4 4.5 4.5 0 0 1-3 4' },
      ],
    },
    eye: {
      box: '0 0 24 24',
      width: 1.5,
      shapes: [
        { d: 'M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z' },
        { d: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z' },
      ],
    },
    compact: {
      box: '0 0 24 24',
      width: 1.5,
      shapes: [
        { d: 'M4 14h6v6' },
        { d: 'M20 10h-6V4' },
        { d: 'M14 10 21 3' },
        { d: 'M3 21l7-7' },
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

  function iconSegment(name, count, label, countFirst = false) {
    const wrap = document.createElement('span');
    wrap.style.display = 'inline-flex';
    wrap.style.alignItems = 'center';
    wrap.style.verticalAlign = 'middle';
    if (countFirst) wrap.style.gap = '2px';
    wrap.title = `${count} ${label}`;
    const icon = svgIcon(name, settings.icon);
    if (countFirst) wrap.append(String(count));
    if (icon) {
      if (countFirst) icon.style.marginRight = '0';
      wrap.append(icon);
    }
    if (!countFirst) wrap.append(String(count));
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
      stats.live
        ? `Turn in progress · ${plural(stats.steps, 'model step', 'model steps')}`
        : `Turn ${fmtDuration(stats.durationMs)} · ${plural(stats.steps, 'model step', 'model steps')}`,
      `Tokens: ${fmtCompact(tokens.generated)} generated (out ${fmtCompact(tokens.output)}, reasoning ${fmtCompact(tokens.reasoning)}) · ${fmtCompact(tokens.input)} input · ${fmtCompact(tokens.cacheRead)} cache read`,
      `Tokens all: ${fmtCompact(tokens.total)}`,
      `Tools: ${plural(stats.tools, 'call', 'calls')} · ${plural(stats.commands, 'command', 'commands')} · ${plural(stats.scripts, 'code run', 'code runs')} · ${plural(stats.web, 'web call', 'web calls')} · ${plural(stats.memory, 'memory call', 'memory calls')} · ${plural(stats.images, 'image', 'images')} · ${plural(stats.vision, 'image viewed', 'images viewed')} · ${plural(stats.compactions, 'compaction', 'compactions')} · ${plural(stats.reads, 'read', 'reads')} · ${plural(stats.searches, 'search', 'searches')}`,
      ...(stats.compactions
        ? [`Compactions: ${stats.compactions} · ${fmtCompact(stats.compactionWords)} words · ${fmtCompact(stats.compactionTokens)} tokens in summaries`]
        : []),
      ...(stats.shellSearches || stats.shellReads || stats.shellWrites
        ? [`Shell internals: ${plural(stats.shellSearches, 'search', 'searches')} · ${plural(stats.shellReads, 'read', 'reads')} · ${plural(stats.shellWrites, 'write', 'writes')}`]
        : []),
      `Words: ${stats.words}`,
      `Files: ${plural(stats.changedFiles, 'changed file', 'changed files')} · +${stats.additions} -${stats.deletions} · read ${stats.readLines} lines in ${plural(stats.readFiles, 'file', 'files')}`,
    ];
    if (stats.thinking) lines.push(`Thinking: ${plural(stats.thinking, 'block', 'blocks')}`);
    if (stats.failed) lines.push(`Failed tools: ${stats.failed}`);
    if (stats.cost) lines.push(`Cost: $${Number(stats.cost).toFixed(6)}`);
    if (stats.model) lines.push(`Model: ${stats.model}`);
    return lines.join('\n');
  }

  function compactionSegment(stats) {
    const wrap = document.createElement('span');
    wrap.className = 'och-compact';
    const words = Number(stats.compactionWords) || 0;
    const tokens = Number(stats.compactionTokens) || 0;
    const count = Number(stats.compactions) || 0;
    wrap.title = `${count} compaction${count === 1 ? '' : 's'} · ${fmtCompact(words)} words · ${fmtCompact(tokens)} tokens in summaries`;
    // Count first, symbol after: the pair is "1 <arrows> 23k", where the token
    // count follows as its own segment.
    wrap.append(segment(String(count)));
    const icon = svgIcon('compact', settings.icon);
    if (icon) {
      icon.style.marginRight = '0';
      wrap.append(icon);
    }
    return wrap;
  }

  function fill(span, stats) {
    span.textContent = '';
    const parts = [];
    const show = settings.show;
    // A live turn's duration is frozen at snapshot time: the collector only
    // rewrites the file every few minutes, so the number lies. Skip it until
    // the turn is finished.
    if (show.duration && !stats.live) {
      const duration = segment(fmtDuration(stats.durationMs), 'och-time');
      parts.push(duration);
    }
    // Order: steps, thinking blocks, words, compactions, tokens, tools, ...
    // A symbol sits between its pair: "5 <think> 5742" and "1 <compact> 23k".
    if (show.steps && stats.steps) parts.push(iconSegment('foot', stats.steps, 'model steps'));
    if (show.thinking && stats.thinking) {
      const think = iconSegment('think', stats.thinking, 'thinking blocks', true);
      think.setAttribute('data-och-symbol', '1');
      parts.push(think);
    }
    if (show.words && stats.words) {
      const words = segment(String(stats.words));
      const prev = parts[parts.length - 1];
      if (prev && prev.getAttribute && prev.getAttribute('data-och-symbol') === '1') {
        words.setAttribute('data-och-join', '1');
        words.style.marginLeft = '3px';
      }
      parts.push(words);
    }
    if (show.compactions && stats.compactions) {
      const compaction = compactionSegment(stats);
      compaction.setAttribute('data-och-symbol', '1');
      parts.push(compaction);
    }
    const generated = Number(stats.tokens?.generated) || 0;
    if (show.tokens && generated) {
      const tokens = segment(fmtCompact(generated));
      const prev = parts[parts.length - 1];
      if (prev && prev.getAttribute && prev.getAttribute('data-och-symbol') === '1') {
        tokens.setAttribute('data-och-join', '1');
        tokens.style.marginLeft = '3px';
      }
      parts.push(tokens);
    }
    if (show.tools && stats.tools) parts.push(iconSegment('tools', stats.tools, 'tool calls'));
    if (show.code && stats.scripts) parts.push(iconSegment('code', stats.scripts, 'code runs'));
    if (show.web && stats.web) parts.push(iconSegment('globe', stats.web, 'web calls'));
    if (show.memory && stats.memory) parts.push(iconSegment('memory', stats.memory, 'memory calls'));
    if (show.images && stats.images) parts.push(iconSegment('image', stats.images, 'images'));
    if (show.vision && stats.vision) parts.push(iconSegment('eye', stats.vision, 'images viewed'));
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
      if (index > 0 && part.getAttribute('data-och-join') !== '1') {
        const sep = document.createElement('span');
        sep.className = 'och-sep';
        sep.textContent = '·';
        span.append(sep);
      }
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
    if (outsideSettings) document.removeEventListener('click', outsideSettings, true);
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

    const previewBox = document.createElement('div');
    previewBox.className = 'och-set-preview';
    const previewLine = document.createElement('span');
    previewLine.className = SPAN_CLASS;
    previewLine.setAttribute('aria-hidden', 'true');
    previewBox.append(previewLine);
    const renderPreview = () => fill(previewLine, PREVIEW_STATS);
    renderPreview();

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
        renderPreview();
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
    ranges.className = 'och-set-ranges';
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
        renderPreview();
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
      renderPreview();
      closeSettings();
    });

    panel.append(head, previewBox, showLabel, grid, sizeLabel, ranges, reset);
    document.body.append(panel);
    settingsPanel = panel;

    const rect = anchor.getBoundingClientRect();
    const width = panel.offsetWidth || 860;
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
    document.addEventListener('click', outsideSettings, true);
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

  // --- Shell rows and image previews in tool calls -------------------------
  // A tool row is div[role=button][class~="group/tool"]: the first text span is
  // the tool name, the description column holds the argument preview. Shell
  // rows get a semantic summary and an inline raw/numbered command panel; Read
  // File rows get a small thumbnail and a larger preview on click. Both stay
  // lazy: no image bytes are fetched until a thumbnail is visible or opened.

  const TOOL_ROW_SELECTOR = '[class~="group/tool"][role="button"]';
  // Some tool calls (Read File, Open in editor) render as a compact file chip
  // row with a tool-row class instead of the group/tool button. Both count.
  const TOOL_ANY_SELECTOR = '[class~="group/tool"], [class*="tool-row"]';
  const IMAGE_EXT_RE = /\.(?:jpe?g|png|webp|gif|avif|bmp)$/i;
  const IMAGE_PATH_RE = /((?:[A-Za-z]:[\\/]|\\\\|\/)?[^\r\n<>"|?*]*?\.(?:jpe?g|png|webp|gif|avif|bmp))(?=$|[\s)\]}"'`,;])/i;
  const IMAGE_CACHE_LIMIT = 40;
  const IMAGE_MAX_BYTES = 12 * 1024 * 1024;
  const IMAGE_FETCH_LIMIT = 2;
  const SHELL_DETAIL_LIMIT = 78;

  function currentProjectDirectory() {
    try {
      const value = localStorage.getItem('lastDirectory');
      return typeof value === 'string' ? value.trim() : '';
    } catch {
      return '';
    }
  }

  const baseName = (value) =>
    String(value || '')
      .replace(/[\\/]+$/, '')
      .split(/[\\/]/)
      .pop() || String(value || '');

  const clip = (value, limit = SHELL_DETAIL_LIMIT) => {
    const text = String(value || '').replace(/\s+/g, ' ').trim();
    return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
  };

  const plainText = (value) =>
    String(value || '')
      .replace(/[\u200b-\u200f\u2060\ufeff]/g, '')
      .replace(/\s+/g, ' ')
      .trim();

  function shortenPaths(value) {
    let text = String(value || '');
    const base = currentProjectDirectory().replace(/[\\/]+$/, '');
    if (base) {
      const escaped = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      text = text.replace(new RegExp(`${escaped}[\\\\/]`, 'gi'), '');
    }
    text = text.replace(/^[\\/]+/, '');
    text = text.replace(/[A-Za-z]:[\\/][^\s"'`;,)]+/g, (match) => `…\\${baseName(match)}`);
    text = text.replace(/\\\\[^\s"'`;,)]+/g, (match) => `…\\${baseName(match)}`);
    return text;
  }

  // --- Shell parsing --------------------------------------------------------

  const SETUP_PATTERNS = [
    /^\[(?:System\.)?Text\.Encoding\]::UTF8$/i,
    /^\[Console\]::OutputEncoding\s*=\s*\[(?:System\.)?Text\.Encoding\]::UTF8$/i,
    /^\[Console\]::OutputEncoding\s*=\s*\[(?:System\.)?Text\.UTF8Encoding\]::new\(\)$/i,
    /^\$OutputEncoding\s*=\s*\[(?:System\.)?Text\.Encoding\]::UTF8$/i,
    /^\$OutputEncoding\s*=\s*(?:New-Object\s+)?(?:System\.)?Text\.UTF8Encoding(?:\s+-ArgumentList\s+.*)?$/i,
    /^chcp(?:\.com)?\s+65001(?:\s*>\s*\$null)?$/i,
    /^\$(?:ProgressPreference|ErrorActionPreference|PSNativeCommandUseErrorActionPreference|PSModuleAutoLoadingPreference)\s*=\s*.+$/i,
    /^\$env:[A-Za-z_][\w]*\s*=\s*.+$/i,
    /^\$[A-Za-z_][\w]*\s*=\s*(?:'[^']*'|"[^"]*"|\d+|true|false|\$[A-Za-z_][\w]*)$/i,
    /^(?:cd|Set-Location|Push-Location|sl)\s+(?:'[^']*'|"[^"]*"|[^\s;]+)$/i,
  ];

  const isSetupSegment = (segment) => SETUP_PATTERNS.some((pattern) => pattern.test(segment.trim()));
  const isEncodingSetup = (segment) =>
    /OutputEncoding|chcp|UTF8Encoding|Text\.Encoding/i.test(segment);

  function splitShell(text) {
    const parts = [];
    let buffer = '';
    let quote = '';
    let depth = 0;
    for (let index = 0; index < text.length; index += 1) {
      const char = text[index];
      if (quote) {
        buffer += char;
        if (char === quote) {
          if (text[index + 1] === quote) {
            buffer += text[index + 1];
            index += 1;
            continue;
          }
          if (text[index - 1] !== '`') quote = '';
        }
        continue;
      }
      if (
        char === '@' &&
        (text[index + 1] === '"' || text[index + 1] === "'") &&
        (index === 0 || /[\s;{(]/.test(text[index - 1]))
      ) {
        return { parts: [text], uncertain: true };
      }
      if (char === '"' || char === "'" || char === '`') {
        quote = char;
        buffer += char;
        continue;
      }
      if (char === '(' || char === '{') depth += 1;
      else if (char === ')' || char === '}') depth = Math.max(0, depth - 1);
      if ((char === ';' || char === '\n' || char === '\r') && depth === 0) {
        if (buffer.trim()) parts.push(buffer.trim());
        buffer = '';
        continue;
      }
      buffer += char;
    }
    if (quote) return { parts: [text], uncertain: true };
    if (buffer.trim()) parts.push(buffer.trim());
    return { parts, uncertain: false };
  }

  function cleanShell(text, truncated) {
    const split = splitShell(text);
    if (split.uncertain) {
      return {
        raw: text,
        commands: [],
        hidden: [],
        setup: 0,
        utf8: 0,
        uncertain: true,
        truncated,
        vars: new Map(),
      };
    }
    const commands = [];
    const hidden = [];
    const vars = new Map();
    let setup = 0;
    let utf8 = 0;
    for (const part of split.parts) {
      const command = part.trim().replace(/^[;&]+|[;&]+$/g, '').trim();
      if (!command) continue;
      const assignment = command.match(/^\$([A-Za-z_][\w]*)\s*=\s*(.+)$/s);
      if (assignment) {
        let value = assignment[2].trim();
        const quoted = /^(['"]).*\1$/s.test(value);
        if (quoted) value = value.slice(1, -1);
        if (
          value &&
          !value.includes('$(') &&
          !value.includes('`') &&
          !/^\$/.test(value) &&
          (quoted || !/\s/.test(value))
        ) {
          vars.set(assignment[1].toLowerCase(), value);
        }
      }
      if (isSetupSegment(command)) {
        setup += 1;
        if (isEncodingSetup(command)) utf8 += 1;
        hidden.push(command);
        continue;
      }
      commands.push(command);
    }
    if (!commands.length) {
      return { raw: text, commands: [], hidden, setup: 0, utf8: 0, uncertain: true, truncated, vars };
    }
    const note =
      setup === 0
        ? ''
        : utf8 === setup
          ? 'UTF-8 setup hidden:'
          : `${setup} setup ${setup === 1 ? 'step' : 'steps'} hidden:`;
    return { raw: text, commands, hidden, setup, utf8, note, uncertain: false, truncated, vars };
  }

  function resolveVars(value, vars) {
    if (!vars || !vars.size) return String(value || '');
    return String(value || '').replace(/\$([A-Za-z_][\w]*)/g, (match, name) => {
      const found = vars.get(name.toLowerCase());
      return found === undefined ? match : found;
    });
  }

  function shellTokens(command) {
    const tokens = [];
    let current = '';
    let quote = '';
    for (let index = 0; index < command.length; index += 1) {
      const char = command[index];
      if (quote) {
        if (char === quote) {
          quote = '';
          continue;
        }
        if (char === '`' && quote === '"' && index + 1 < command.length) {
          current += command[index + 1];
          index += 1;
          continue;
        }
        current += char;
        continue;
      }
      if (char === '"' || char === "'") {
        quote = char;
        continue;
      }
      if (/\s/.test(char)) {
        if (current) tokens.push(current);
        current = '';
        continue;
      }
      current += char;
    }
    if (current) tokens.push(current);
    return tokens;
  }

  function optionValue(args, names) {
    for (let index = 0; index < args.length; index += 1) {
      const lower = args[index].toLowerCase();
      for (const name of names) {
        if (lower === name) return args[index + 1] || '';
        if (lower.startsWith(`${name}:`) || lower.startsWith(`${name}=`)) {
          return args[index].slice(name.length + 1);
        }
      }
    }
    return '';
  }

  function describeCommand(command, vars) {
    const text = String(command || '').trim().replace(/^&\s+/, '');
    if (!text) return null;
    if (text.startsWith('[')) return { verb: 'powershell', detail: clip(shortenPaths(text), 70) };
    const assignment = text.match(/^\$[A-Za-z_][\w]*\s*=\s*(.+)$/s);
    if (assignment && !/^['"]/.test(assignment[1].trim())) {
      const nested = describeCommand(assignment[1], vars);
      if (nested) return nested;
    }
    const tokens = shellTokens(text).map((token) => resolveVars(token, vars));
    if (!tokens.length) return null;
    const exe = baseName(tokens[0]).replace(/\.(?:exe|cmd|bat|ps1)$/i, '').toLowerCase();
    const args = tokens.slice(1);
    const positional = args.filter((arg) => !arg.startsWith('-') && !arg.startsWith('/'));
    const has = (...flags) => args.some((arg) => flags.some((flag) => arg.toLowerCase() === flag));
    const flagValue = (...names) => optionValue(args, names);
    const detail = (value, limit = SHELL_DETAIL_LIMIT) => clip(shortenPaths(value), limit);

    if (exe === 'node' || exe === 'nodejs') {
      if (has('--check', '-c')) return { verb: 'node', detail: `check ${detail(positional[0] || '')}` };
      if (has('-e', '--eval', '-p', '--print')) return { verb: 'node', detail: 'eval' };
      if (has('-v', '--version')) return { verb: 'node', detail: 'version' };
      if (positional[0]) return { verb: 'node', detail: detail(positional[0]) };
      return { verb: 'node', detail: '' };
    }

    if (exe === 'npm' || exe === 'pnpm' || exe === 'yarn' || exe === 'bun') {
      const sub = args[0] || '';
      if (sub === 'run' && args[1]) return { verb: exe, detail: `run ${args[1]}` };
      if (sub === 'test' || sub === 't') return { verb: exe, detail: 'test' };
      if (sub === 'install' || sub === 'i' || sub === 'ci' || sub === 'add') {
        return { verb: exe, detail: args[1] ? `install ${args[1]}` : 'install' };
      }
      if (sub) return { verb: exe, detail: clip([sub, args[1]].filter(Boolean).join(' '), 50) };
      return { verb: exe, detail: '' };
    }

    if (exe === 'git') {
      const verb = args[0] && !args[0].startsWith('-') ? args[0] : '';
      const rest = args.slice(1).filter((arg) => !arg.startsWith('-'));
      return { verb: 'git', detail: clip(shortenPaths([verb, ...rest.slice(0, 2)].filter(Boolean).join(' ')), 64) };
    }

    if (exe === 'py' || exe === 'python' || exe === 'python3' || exe === 'py.exe') {
      let rest = args.slice();
      if (rest[0] === '-3' || rest[0] === '-3.12' || rest[0] === '-3.13') rest = rest.slice(1);
      if (rest.includes('-c')) return { verb: 'python', detail: 'eval' };
      if (rest[0] === '-m' && rest[1]) return { verb: 'python', detail: rest[1] };
      if (rest[0] && !rest[0].startsWith('-')) return { verb: 'python', detail: detail(rest[0]) };
      return { verb: 'python', detail: 'version' };
    }

    if (exe === 'select-string') {
      const path = flagValue('-path', '-literalpath') || positional[0] || '';
      return { verb: 'search', detail: detail(path) };
    }
    if (exe === 'get-childitem' || exe === 'gci' || exe === 'ls' || exe === 'dir') {
      const path = flagValue('-path', '-literalpath') || positional[0] || '.';
      return { verb: 'list', detail: detail(path) };
    }
    if (exe === 'get-content' || exe === 'cat' || exe === 'type') {
      const path = flagValue('-path', '-literalpath') || positional[0] || '';
      return { verb: 'read', detail: detail(path) };
    }
    if (exe === 'set-content' || exe === 'add-content' || exe === 'out-file') {
      const path = flagValue('-path', '-literalpath', '-filepath') || positional[0] || '';
      return { verb: 'write', detail: detail(path) };
    }
    if (exe === 'copy-item' || exe === 'cp' || exe === 'robocopy') {
      const source = flagValue('-path', '-literalpath') || positional[0] || '';
      const target = flagValue('-destination') || positional[1] || '';
      return { verb: 'copy', detail: clip(shortenPaths([source, target].filter(Boolean).join(' → ')), 64) };
    }
    if (exe === 'move-item' || exe === 'mv') {
      const source = flagValue('-path', '-literalpath') || positional[0] || '';
      const target = flagValue('-destination') || positional[1] || '';
      return { verb: 'move', detail: clip(shortenPaths([source, target].filter(Boolean).join(' → ')), 64) };
    }
    if (exe === 'remove-item' || exe === 'rm' || exe === 'del' || exe === 'erase') {
      const path = flagValue('-path', '-literalpath') || positional[0] || '';
      return { verb: 'remove', detail: detail(path) };
    }
    if (exe === 'new-item' || exe === 'mkdir' || exe === 'md') {
      const path = flagValue('-path') || positional[0] || '';
      return { verb: 'create', detail: detail(path) };
    }
    if (exe === 'compress-archive') {
      const target = flagValue('-destinationpath') || positional[0] || '';
      return { verb: 'zip', detail: detail(target) };
    }
    if (exe === 'expand-archive') {
      const target = flagValue('-destinationpath') || positional[1] || positional[0] || '';
      return { verb: 'unzip', detail: detail(target) };
    }
    if (exe === 'invoke-webrequest' || exe === 'iwr' || exe === 'curl' || exe === 'wget') {
      const url = flagValue('-uri', '-url') || positional[0] || '';
      return { verb: 'fetch', detail: detail(url) };
    }
    if (exe === 'get-process' || exe === 'gps') {
      const name = flagValue('-name') || positional[0] || '';
      return { verb: 'processes', detail: detail(name) };
    }
    if (exe === 'get-nettcpconnection') {
      return { verb: 'net', detail: clip(positional.join(' '), 50) };
    }
    if (exe === 'get-item' || exe === 'stat') {
      const path = flagValue('-path', '-literalpath') || positional[0] || '';
      return { verb: 'stat', detail: detail(path) };
    }
    if (exe === 'test-path') {
      const path = flagValue('-path', '-literalpath') || positional[0] || '';
      return { verb: 'exists', detail: detail(path) };
    }
    if (exe === 'wscript' || exe === 'cscript') {
      return { verb: 'script', detail: detail(positional[0] || '') };
    }
    if (exe === 'taskkill') {
      return { verb: 'kill', detail: clip(args.filter((arg) => !arg.startsWith('/')).join(' '), 50) };
    }
    if (exe === 'start-process') {
      return { verb: 'start', detail: detail(positional[0] || '') };
    }
    if (exe === 'cmd' || exe === 'cmd.exe') {
      return { verb: 'cmd', detail: clip(shortenPaths(args.join(' ').replace(/^\/c\s+/i, '')), 64) };
    }
    if (exe === 'powershell' || exe === 'pwsh') {
      const file = flagValue('-file', '-f');
      if (file) return { verb: 'powershell', detail: detail(file) };
      const inner = flagValue('-command', '-c');
      if (inner) {
        const nested = describeCommand(inner);
        return nested ? { verb: 'powershell', detail: clip(`${nested.verb} ${nested.detail}`, 64) } : { verb: 'powershell', detail: detail(inner) };
      }
      return { verb: 'powershell', detail: clip(shortenPaths(args.join(' ')), 64) };
    }
    if (exe === 'pip' || exe === 'pip3' || exe === 'uv' || exe === 'cargo' || exe === 'go' || exe === 'dotnet' || exe === 'gh' || exe === 'docker' || exe === 'sqlite3') {
      return { verb: exe, detail: clip(shortenPaths(args.slice(0, 3).join(' ')), 60) };
    }

    return { verb: exe || 'shell', detail: clip(shortenPaths(args.join(' ')), 64) };
  }

  function summarizeShell(cleaned) {
    if (cleaned.uncertain || !cleaned.commands.length) {
      return { ...cleaned, verb: 'shell', detail: clip(shortenPaths(cleaned.raw), 64), extra: 0 };
    }
    const first = cleaned.commands[0];
    const described = describeCommand(first, cleaned.vars);
    return {
      ...cleaned,
      verb: described?.verb || 'shell',
      detail: described?.detail || clip(shortenPaths(first), 64),
      extra: Math.max(0, cleaned.commands.length - 1),
    };
  }

  // --- Shared tool row lookup ----------------------------------------------

  function toolRowInfo(row) {
    const isOwnControl = (element) =>
      Boolean(element.closest('.och-img-thumb, .och-img-large, .och-shell-panel'));
    const insideShellLine = (element) => {
      const line = element.closest('.och-shell-line');
      return Boolean(line && line !== element);
    };
    const markedDesc = row.querySelector('[data-och-shell-desc]');
    const titleCandidates = [...row.querySelectorAll('span, div, a, button, p')].filter((element) => {
      if (isOwnControl(element)) return false;
      const text = plainText(element.textContent);
      return text === 'Shell' || text === 'Read File';
    });
    const titleElement =
      titleCandidates.find((element) => element.children.length === 0) ||
      titleCandidates[titleCandidates.length - 1] ||
      null;
    // File-chip rows keep the label as bare text in a wider container, so the
    // exact-text span lookup can miss it.
    const rowLead = plainText(row.textContent).trimStart();
    const title = titleElement
      ? plainText(titleElement.textContent)
      : /^Read File\b/.test(rowLead)
        ? 'Read File'
        : /^Shell\b/.test(rowLead)
          ? 'Shell'
          : '';
    if (!title) return null;
    const isDuration = (text) => /^\d+(?:\.\d+)?s$/i.test(text);
    const spans = [...row.querySelectorAll('span')].filter(
      (span) =>
        !isOwnControl(span) &&
        !insideShellLine(span) &&
        span.children.length === 0 &&
        plainText(span.textContent).length > 0 &&
        !isDuration(plainText(span.textContent)),
    );
    const titled = [...row.querySelectorAll('span[title]')].filter(
      (span) =>
        !isOwnControl(span) &&
        !insideShellLine(span) &&
        span !== titleElement &&
        plainText(span.textContent) !== title &&
        !isDuration(plainText(span.textContent)) &&
        span.closest(TOOL_ANY_SELECTOR) === row,
    );
    let descSpan =
      markedDesc ||
      titled[titled.length - 1] ||
      spans.find((span) => span !== titleElement && !isOwnControl(span));
    if (title === 'Shell' && !markedDesc) {
      const textCandidates = [...row.querySelectorAll('span')]
        .filter(
          (span) =>
            !isOwnControl(span) &&
            !insideShellLine(span) &&
            span !== titleElement &&
            span.closest(TOOL_ANY_SELECTOR) === row,
        )
        .map((span) => ({ span, text: plainText(span.textContent) }))
        .filter((candidate) => candidate.text && candidate.text !== 'Shell' && !isDuration(candidate.text))
        .sort((left, right) => right.text.length - left.text.length);
      if (textCandidates[0]) descSpan = textCandidates[0].span;
    }
    if (title === 'Read File') {
      const imageTitle = [...row.querySelectorAll('[title]')].find(
        (element) =>
          !isOwnControl(element) &&
          element !== titleElement &&
          element.closest(TOOL_ANY_SELECTOR) === row &&
          parseImagePath(element.getAttribute('title')),
      );
      if (imageTitle) {
        descSpan = imageTitle;
      } else {
        const textCandidates = [...row.querySelectorAll('div, span, code, a, p')]
          .filter((element) => !isOwnControl(element) && element !== titleElement)
          .map((element) => ({
            element,
            text: plainText(element.textContent),
            path: parseImagePath(element.textContent),
          }))
          .filter(
            (candidate) =>
              candidate.path && !candidate.text.includes('Read File') && candidate.text.length < 400,
          )
          .sort((left, right) => right.text.length - left.text.length);
        if (textCandidates[0]) descSpan = textCandidates[0].element;
      }
      // Inline tool groups may keep the path outside div/span; the row itself
      // is still a safe place for the thumbnail.
      if (!descSpan) descSpan = row;
    }
    if (!descSpan) return null;
    return { title, titleSpan: titleElement, descSpan, descCol: descSpan.parentElement };
  }

  function readReactPart(row) {
    try {
      let node = row;
      while (node) {
        for (const key of Object.getOwnPropertyNames(node)) {
          if (!key.startsWith('__reactFiber$')) continue;
          let fiber = node[key];
          for (let depth = 0; fiber && depth < 24; depth += 1, fiber = fiber.return) {
            const part = fiber.memoizedProps && fiber.memoizedProps.part;
            if (part && part.state && part.state.input) return part;
          }
        }
        node = node.parentElement;
      }
    } catch {
      // React internals are an optimization; the visible preview is the fallback.
    }
    return null;
  }

  function selectionInside(element) {
    const selection = window.getSelection?.();
    return Boolean(
      selection &&
        !selection.isCollapsed &&
        selection.rangeCount &&
        element.contains(selection.getRangeAt(0).startContainer),
    );
  }

  function nativeToolExpanded(row) {
    const wrapper = row.parentElement;
    if (!wrapper) return false;
    for (const child of wrapper.children) {
      if (child === row) continue;
      if (child.hasAttribute('data-och-shell-panel') || child.hasAttribute('data-och-image-panel')) continue;
      if (!child.hasAttribute('aria-hidden')) continue;
      return child.getAttribute('aria-hidden') === 'false';
    }
    return false;
  }

  // --- Shell rows -----------------------------------------------------------

  let shellSeq = 0;
  const shellOpen = new Set();
  const shellCache = new Map();
  const shellPartCache = new WeakMap();

  function shellRowKey(row) {
    let key = row.getAttribute('data-och-shell-key');
    if (!key) {
      key = `och-shell-row-${++shellSeq}`;
      row.setAttribute('data-och-shell-key', key);
    }
    return key;
  }

  function shellFromRow(row) {
    const info = toolRowInfo(row);
    if (!info) return null;
    const visible = (info.descSpan.getAttribute('title') || info.descSpan.textContent || '').trim();
    let part = null;
    const cached = shellPartCache.get(row);
    if (cached && cached.visible === visible && Date.now() - cached.at < 10_000) {
      part = cached.part;
    } else {
      part = readReactPart(row);
      shellPartCache.set(row, { visible, part, at: Date.now() });
    }
    const shellPart = part && (part.tool === 'shell' || part.tool === 'bash') ? part : null;
    if (info.title !== 'Shell' && !shellPart) return null;
    const command = shellPart && typeof shellPart.state?.input?.command === 'string' ? shellPart.state.input.command : '';
    const raw = command || visible;
    if (!raw) return null;
    const truncated = !command && visible.length >= 118;
    const sig = shellPart?.id || `${raw.length}:${raw.slice(0, 40)}:${raw.slice(-20)}`;
    if (shellCache.size > 200) shellCache.clear();
    if (!shellCache.has(sig)) {
      const shell = summarizeShell(cleanShell(raw, truncated));
      shell.sig = sig;
      shellCache.set(sig, shell);
    }
    return { sig, info, shell: shellCache.get(sig), part };
  }

  // The command's own output: a count for the row pill and a bounded preview
  // for the panel. Cached by part so a large result is not re-split every scan.
  const shellOutputCache = new WeakMap();
  const shellTextEncoder = new TextEncoder();

  function shellOutput(part) {
    const source = fullPartFor(part);
    if (!source || typeof source !== 'object') return null;
    const state = source.state || {};
    if (state.status !== 'completed') return null;
    const content = state.output ?? state.content;
    const cached = shellOutputCache.get(part);
    if (cached && cached.content === content) return cached.value;
    const text = Array.isArray(content)
      ? content.map((block) => String(block?.text ?? '')).join('\n')
      : typeof content === 'string'
        ? content
        : '';
    let value = null;
    if (text) {
      const lines = text.split(/\r?\n/);
      if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
      value = {
        text,
        lines: lines.length,
        bytes: shellTextEncoder.encode(text).length,
      };
    }
    shellOutputCache.set(part, { content, value });
    return value;
  }

  function updateShellOutput(span, output) {
    let pill = span.querySelector('.och-shell-output');
    if (!output || output.lines === 0) {
      pill?.remove();
      return;
    }
    if (!pill) {
      pill = document.createElement('span');
      pill.className = 'och-shell-output';
      const more = span.querySelector('.och-shell-more');
      if (more) more.after(pill);
      else span.append(pill);
    }
    const label = `output ${output.lines}`;
    if (pill.textContent !== label) pill.textContent = label;
    pill.title = `${output.lines} ${output.lines === 1 ? 'line' : 'lines'} · ${output.bytes} bytes`;
  }

  function shellOutputPreview(output) {
    const lines = output.text.split(/\r?\n/);
    if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
    const limit = 40;
    const shown = lines.slice(0, limit);
    const rest = lines.length - shown.length;
    return { text: shown.join('\n'), rest };
  }

  function renderShellPanelOutput(panel, output) {
    const existing = panel.querySelector('.och-shell-output-block');
    if (!output || output.lines === 0) {
      existing?.remove();
      return;
    }
    let block = existing;
    if (!block) {
      block = document.createElement('div');
      block.className = 'och-shell-output-block';
      const label = document.createElement('div');
      label.className = 'och-shell-label';
      label.textContent = 'Output';
      const pre = document.createElement('pre');
      pre.className = 'och-shell-raw och-shell-output-text';
      block.append(label, pre);
      panel.append(block);
    }
    const pre = block.querySelector('.och-shell-output-text');
    if (!pre) return;
    const sig = `${output.lines}:${output.bytes}`;
    if (pre.getAttribute('data-och-output-sig') === sig) return;
    pre.setAttribute('data-och-output-sig', sig);
    const preview = shellOutputPreview(output);
    pre.textContent = preview.rest > 0 ? `${preview.text}\n… +${preview.rest} more lines` : preview.text;
    pre.title = `${output.lines} lines · ${output.bytes} bytes`;
  }

  function renderShellSpan(span, shell, open, sig) {
    span.classList.add('och-shell-line');
    span.setAttribute('data-och-shell-sig', sig);
    span.setAttribute('data-och-shell-toggle', '1');
    span.setAttribute('data-och-shell-desc', '1');
    span.setAttribute('tabindex', '0');
    span.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (span.firstElementChild?.classList.contains('och-shell-verb')) return;
    span.replaceChildren();
    const verb = document.createElement('b');
    verb.className = 'och-shell-verb';
    verb.textContent = shell.verb;
    span.append(verb);
    if (shell.detail) {
      const separator = document.createElement('span');
      separator.className = 'och-shell-sep';
      separator.textContent = ' · ';
      span.append(separator);
      const detail = document.createElement('span');
      detail.className = 'och-shell-detail';
      detail.textContent = shell.detail;
      span.append(detail);
    }
    if (shell.extra > 0) {
      const more = document.createElement('span');
      more.className = 'och-shell-more';
      more.textContent = `+${shell.extra}`;
      span.append(more);
    }
  }

  function createShellPanel(shell, output = null) {
    const panel = document.createElement('div');
    panel.className = 'och-shell-panel';
    panel.hidden = true;
    panel.setAttribute('data-och-shell-panel', shell.sig);
    panel.setAttribute('data-och-shell-for', shell.sig);

    const label = document.createElement('div');
    label.className = 'och-shell-label';
    label.textContent = 'Command';

    const raw = document.createElement('pre');
    raw.className = 'och-shell-raw';
    raw.textContent = shell.truncated ? `${shell.raw} …` : shell.raw;

    panel.append(label, raw);

    if (shell.commands.length > 0 && (shell.commands.length > 1 || shell.commands[0] !== shell.raw || shell.setup > 0)) {
      const list = document.createElement('ol');
      list.className = 'och-shell-list';
      for (const command of shell.commands) {
        const item = document.createElement('li');
        const code = document.createElement('code');
        code.textContent = shortenPaths(resolveVars(command, shell.vars));
        item.append(code);
        list.append(item);
      }
      panel.append(list);
    }

    if (shell.note) {
      const note = document.createElement('div');
      note.className = 'och-shell-note';
      note.textContent = shell.note;
      if (shell.hidden?.length) {
        const hiddenList = document.createElement('ul');
        hiddenList.className = 'och-shell-hidden-list';
        for (const command of shell.hidden) {
          const item = document.createElement('li');
          item.textContent = clip(command, 140);
          hiddenList.append(item);
        }
        note.append(hiddenList);
      }
      panel.append(note);
    }
    if (shell.uncertain) {
      const note = document.createElement('div');
      note.className = 'och-shell-note';
      note.textContent = 'Complex command: shown raw, not split.';
      panel.append(note);
    }
    renderShellPanelOutput(panel, output);
    return panel;
  }

  function decorateShellRow(row, info) {
    const derived = shellFromRow(row);
    if (!derived) {
      clearShellRow(row);
      return;
    }
    const { sig, shell, part } = derived;
    const rowKey = shellRowKey(row);
    const open = shellOpen.has(rowKey);
    const span = info.descSpan;
    renderShellSpan(span, shell, open, sig);
    const output = shellOutput(part);
    updateShellOutput(span, output);
    row.setAttribute('data-och-shell-row', '1');

    let panelId = row.getAttribute('data-och-shell-panelid');
    let panel = panelId ? document.querySelector(`[data-och-shell-panel="${panelId}"]`) : null;
    if (open) {
      if (!panel) {
        if (!panelId) {
          panelId = `och-shell-${++shellSeq}`;
          row.setAttribute('data-och-shell-panelid', panelId);
        }
        panel = createShellPanel(shell, output);
        panel.setAttribute('data-och-shell-panel', panelId);
        row.after(panel);
      }
      panel.hidden = false;
      renderShellPanelOutput(panel, output);
      span.setAttribute('aria-expanded', 'true');
    } else {
      if (panel) {
        panel.remove();
      }
      span.setAttribute('aria-expanded', 'false');
    }
  }

  function clearShellRow(row) {
    if (!row.hasAttribute('data-och-shell-row') && !row.hasAttribute('data-och-shell-panelid')) return;
    const panelId = row.getAttribute('data-och-shell-panelid');
    const rowKey = row.getAttribute('data-och-shell-key');
    if (rowKey) shellOpen.delete(rowKey);
    if (panelId) {
      const panel = document.querySelector(`[data-och-shell-panel="${panelId}"]`);
      if (panel) panel.remove();
    }
    for (const span of row.querySelectorAll('[data-och-shell-sig]')) {
      span.removeAttribute('data-och-shell-sig');
      span.removeAttribute('data-och-shell-toggle');
      span.removeAttribute('data-och-shell-desc');
      span.removeAttribute('tabindex');
      span.removeAttribute('aria-expanded');
      span.classList.remove('och-shell-line');
    }
    row.removeAttribute('data-och-shell-row');
    row.removeAttribute('data-och-shell-panelid');
    row.removeAttribute('data-och-shell-key');
  }

  // --- Image thumbnails -----------------------------------------------------

  let imageSeq = 0;
  let imageObserver = null;
  const imageCache = new Map();
  const imageQueue = [];
  const imageMissing = new Set();
  let imageActive = 0;

  // Height comes from settings; width follows the picture's aspect ratio.
  function applyThumbVars() {
    const height = Math.max(32, Math.min(240, Number(settings.thumbHeight) || 54));
    let vars = document.getElementById('och-chat-turns-vars');
    if (!vars) {
      vars = document.createElement('style');
      vars.id = 'och-chat-turns-vars';
      document.head.append(vars);
    }
    vars.textContent = `:root{--och-img-height:${height}px;}`;
  }

  // Thumbnails can outlive their source file. Kept in IndexedDB as small JPEG
  // blobs (one per path), pruned by age when the option is on.
  const IDB_NAME = 'och-home-stats';
  const IDB_STORE = 'thumbs';
  let idbPromise = null;

  function idbOpen() {
    if (idbPromise) return idbPromise;
    idbPromise = new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        reject(new Error('no indexedDB'));
        return;
      }
      const request = indexedDB.open(IDB_NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(IDB_STORE);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return idbPromise;
  }

  async function idbGet(key) {
    try {
      const db = await idbOpen();
      return await new Promise((resolve, reject) => {
        const request = db.transaction(IDB_STORE, 'readonly').objectStore(IDB_STORE).get(key);
        request.onsuccess = () => resolve(request.result || null);
        request.onerror = () => reject(request.error);
      });
    } catch {
      return null;
    }
  }

  async function idbPut(key, value) {
    try {
      const db = await idbOpen();
      await new Promise((resolve, reject) => {
        const request = db.transaction(IDB_STORE, 'readwrite').objectStore(IDB_STORE).put(value, key);
        request.onsuccess = () => resolve();
        request.onerror = () => reject(request.error);
      });
    } catch {
      // Storage may be full or blocked; the preview still works for this page.
    }
  }

  async function idbPrune(days) {
    if (!(days > 0)) return;
    try {
      const db = await idbOpen();
      const store = db.transaction(IDB_STORE, 'readwrite').objectStore(IDB_STORE);
      const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
      await new Promise((resolve) => {
        const request = store.openCursor();
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor) {
            resolve();
            return;
          }
          const savedAt = Number(cursor.value?.savedAt) || 0;
          if (savedAt && savedAt < cutoff) cursor.delete();
          cursor.continue();
        };
        request.onerror = () => resolve();
      });
    } catch {
      // ignore a storage hiccup
    }
  }

  async function idbClear() {
    try {
      const db = await idbOpen();
      await new Promise((resolve) => {
        const request = db.transaction(IDB_STORE, 'readwrite').objectStore(IDB_STORE).clear();
        request.onsuccess = () => resolve();
        request.onerror = () => resolve();
      });
    } catch {
      // ignore
    }
  }

  // The thumbnail is a sibling right after the tool row, so it can sit on its
  // own line; the row keeps only the id that links the two.
  function imageThumbFor(row, id) {
    if (!row || !id) return null;
    return row.querySelector(`.och-img-thumb[data-och-image-for="${id}"]`);
  }

  // One row, two text lines: picture on the left, "Read File" and the path on
  // the right. The native label, icons and path stay in the DOM but hidden, so
  // React's own updates survive; clearing the row brings them back.
  function decorateImageLane(row, descSpan, path) {
    row.setAttribute('data-och-image-lane', '1');
    for (const child of [...row.children]) {
      if (child.classList.contains('och-img-thumb') || child.classList.contains('och-img-body')) continue;
      child.setAttribute('data-och-img-hidden', '1');
      child.style.display = 'none';
    }
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (node.parentElement?.closest('.och-img-thumb, .och-img-body')) continue;
      if (node.parentElement?.hasAttribute('data-och-img-unwrap')) continue;
      if (!/^\s*$/.test(node.nodeValue || '')) nodes.push(node);
    }
    for (const node of nodes) {
      const wrapper = document.createElement('span');
      wrapper.setAttribute('data-och-img-hidden', '1');
      wrapper.setAttribute('data-och-img-unwrap', '1');
      wrapper.style.display = 'none';
      node.parentNode.insertBefore(wrapper, node);
      wrapper.appendChild(node);
    }
    let body = row.querySelector(':scope > .och-img-body');
    if (!body) {
      body = document.createElement('div');
      body.className = 'och-img-body';
      body.innerHTML =
        '<span class="och-img-title">Read File</span>' +
        '<span class="och-img-path"></span>' +
        '<button type="button" class="och-img-gear" data-och-img-gear="1" aria-label="Preview settings" aria-expanded="false" title="Preview size and storage">\u2699</button>';
      row.append(body);
    }
    const pathSpan = body.querySelector('.och-img-path');
    if (pathSpan && pathSpan.textContent !== path) pathSpan.textContent = path;
  }

  // --- Preview settings and context menu -----------------------------------

  let imageSettingsPanel = null;

  function desktopCall(command, args) {
    const bridge = window.__OPENCHAMBER_DESKTOP__;
    if (!bridge || typeof bridge.invoke !== 'function') {
      return Promise.reject(new Error('desktop bridge unavailable'));
    }
    return Promise.resolve(bridge.invoke(command, args));
  }

  function closeImageSettings() {
    if (!imageSettingsPanel) return;
    imageSettingsPanel.remove();
    imageSettingsPanel = null;
    for (const gear of document.querySelectorAll('[data-och-img-gear][aria-expanded="true"]')) {
      gear.setAttribute('aria-expanded', 'false');
    }
  }

  function openImageSettings(gear) {
    closeImageMenu();
    if (imageSettingsPanel) {
      closeImageSettings();
      return;
    }
    const panel = document.createElement('div');
    panel.className = 'och-img-settings';
    panel.innerHTML = `
      <div class="row"><span>Preview height</span><input type="number" min="32" max="240" step="2" data-och-img-height value="${Math.round(Number(settings.thumbHeight) || 54)}"></div>
      <div class="row"><label><input type="checkbox" data-och-img-keep ${settings.keepThumbs ? 'checked' : ''}> Keep thumbnails</label></div>
      <div class="row"><span>Keep for</span><select data-och-img-days>
        ${[7, 30, 90, 365, 0].map((d) => `<option value="${d}"${Number(settings.thumbDays) === d ? ' selected' : ''}>${d === 0 ? 'forever' : d + ' days'}</option>`).join('')}
      </select></div>
      <div class="row"><button type="button" data-och-img-clear>Clear saved</button><span class="hint" data-och-img-note></span></div>
      <div class="hint">Saved thumbs stay after the file is gone; they live in IndexedDB and are pruned by age.</div>
    `;
    document.body.append(panel);
    imageSettingsPanel = panel;
    gear.setAttribute('aria-expanded', 'true');
    const rect = gear.getBoundingClientRect();
    const width = 232;
    const height = panel.offsetHeight || 150;
    panel.style.left = `${Math.max(8, Math.min(window.innerWidth - width - 8, rect.right - width))}px`;
    panel.style.top = `${Math.min(window.innerHeight - height - 8, rect.bottom + 6)}px`;
    panel.addEventListener('change', (event) => {
      const target = event.target;
      if (target.matches('[data-och-img-height]')) {
        settings.thumbHeight = Math.max(32, Math.min(240, Number(target.value) || 54));
        saveSettings();
        applyThumbVars();
      } else if (target.matches('[data-och-img-keep]')) {
        settings.keepThumbs = Boolean(target.checked);
        saveSettings();
        if (settings.keepThumbs) idbPrune(Number(settings.thumbDays) || 0);
      } else if (target.matches('[data-och-img-days]')) {
        settings.thumbDays = Number(target.value) || 0;
        saveSettings();
      }
    });
    panel.addEventListener('click', (event) => {
      if (event.target.closest('[data-och-img-clear]')) {
        idbClear().then(() => {
          const note = panel.querySelector('[data-och-img-note]');
          if (note) note.textContent = 'cleared';
        });
      }
    });
  }

  let imageMenu = null;

  function closeImageMenu() {
    if (!imageMenu) return;
    imageMenu.remove();
    imageMenu = null;
  }

  function openImageMenu(x, y, path) {
    closeImageSettings();
    if (!path) return;
    const menu = document.createElement('div');
    menu.className = 'och-img-menu';
    const bridge = Boolean(window.__OPENCHAMBER_DESKTOP__?.invoke);
    menu.innerHTML = `
      ${bridge ? '<button type="button" data-och-img-open>Open</button>' +
        '<button type="button" data-och-img-reveal>Reveal in File Explorer</button>' +
        '<div class="sep"></div>' : ''}
      <button type="button" data-och-img-copy>Copy path</button>
    `;
    document.body.append(menu);
    imageMenu = menu;
    const width = menu.offsetWidth || 196;
    const height = menu.offsetHeight || 90;
    menu.style.left = `${Math.max(8, Math.min(window.innerWidth - width - 8, x))}px`;
    menu.style.top = `${Math.max(8, Math.min(window.innerHeight - height - 8, y))}px`;
    menu.addEventListener('click', (event) => {
      const target = event.target.closest('button');
      if (!target) return;
      if (target.hasAttribute('data-och-img-open')) desktopCall('desktop_open_path', { path }).catch(() => {});
      else if (target.hasAttribute('data-och-img-reveal')) desktopCall('desktop_reveal_path', { path }).catch(() => {});
      else if (target.hasAttribute('data-och-img-copy')) navigator.clipboard?.writeText(path).catch(() => {});
      closeImageMenu();
    });
  }

  function stripImageLane(row) {
    for (const element of [...row.querySelectorAll('[data-och-img-hidden="1"]')]) {
      if (element.hasAttribute('data-och-img-unwrap')) element.replaceWith(element.textContent);
      else {
        element.style.display = '';
        element.removeAttribute('data-och-img-hidden');
      }
    }
    for (const body of [...row.querySelectorAll(':scope > .och-img-body')]) body.remove();
    row.removeAttribute('data-och-image-lane');
  }

  const isImagePath = (value) => typeof value === 'string' && IMAGE_EXT_RE.test(value.trim());
  const isAbsolutePath = (value) => /^(?:[A-Za-z]:[\\/]|\\\\|\/)/.test(value);

  function parseImagePath(value) {
    if (typeof value !== 'string') return null;
    let text = value.replace(/[\u200b-\u200f\u2060\ufeff]/g, '').trim();
    if (!text) return null;
    text = text.replace(/^[`"'\u201c\u201d]+/, '').replace(/[`"'\u201c\u201d]+$/, '');
    const direct = text.replace(/[\s,;]+$/, '');
    if (isImagePath(direct)) return direct;
    const match = text.match(IMAGE_PATH_RE);
    if (!match) return null;
    let path = match[1].trim().replace(/^file:\/\/\/?/i, '');
    path = path.replace(/^[\u2026\u00b7\u2022\s]+/, '').replace(/[\s,;]+$/, '');
    return isImagePath(path) ? path : null;
  }

  // --- Read rows: how many lines the tool actually returned ---------------
  function readRowPath(part, info) {
    const input = part?.state?.input || {};
    const direct = String(input.path || input.filePath || input.file || '').trim();
    if (direct) return direct;
    const title = info?.descSpan?.getAttribute?.('title') || '';
    return plainText(title || info?.descSpan?.textContent || '');
  }

  const readLineCache = new WeakMap();

  function readRowLineCount(part) {
    const source = fullPartFor(part);
    if (!source || typeof source !== 'object') return 0;
    const state = source.state || {};
    if (state.status !== 'completed') return 0;
    const content = state.output ?? state.content;
    const cached = readLineCache.get(part);
    if (cached && cached.content === content) return cached.lines;
    // Counting lines of a large read result on every scan is wasteful; the
    // part object is stable, so cache against its content.
    const lines = Array.isArray(content)
      ? content.reduce((sum, block) => sum + clientLineCount(block?.text), 0)
      : clientLineCount(content);
    readLineCache.set(part, { content, lines });
    return lines;
  }

  function clearReadLines(row) {
    for (const node of [...row.querySelectorAll('[data-och-read-lines]')]) node.remove();
  }

  function decorateReadRow(row, info) {
    const part = readReactPart(row);
    if (!part || part.tool !== 'read') {
      clearReadLines(row);
      return;
    }
    const path = readRowPath(part, info);
    // Image rows show a thumbnail lane; a line count there is noise.
    if (row.hasAttribute('data-och-image-id') || isImagePath(path) || parseImagePath(path)) {
      clearReadLines(row);
      return;
    }
    const lines = readRowLineCount(part);
    let badge = row.querySelector('[data-och-read-lines]');
    if (!lines) {
      badge?.remove();
      return;
    }
    if (!badge) {
      badge = document.createElement('span');
      badge.className = 'och-read-lines';
      badge.setAttribute('data-och-read-lines', '1');
    }
    badge.textContent = `${lines} ${lines === 1 ? 'line' : 'lines'}`;
    badge.title = `${lines} ${lines === 1 ? 'line' : 'lines'} read`;
    const anchor = info?.descSpan || row;
    if (anchor === row) {
      if (badge.parentElement !== row) row.append(badge);
    } else if (badge.previousElementSibling !== anchor) {
      anchor.after(badge);
    }
  }

  function absoluteImagePath(path) {
    if (isAbsolutePath(path)) return path;    const base = currentProjectDirectory();
    if (!base) return '';
    const separator = base.includes('\\') ? '\\' : '/';
    const normalizedBase = base.replace(/[\\/]+$/, '');
    const relative = path.replace(/^\.?[\\/]+/, '').replace(/[\\/]+/g, separator);
    const firstSegment = relative.split(/[\\/]/)[0].toLowerCase();
    const baseLeaf = baseName(normalizedBase).toLowerCase();
    const root =
      firstSegment && firstSegment === baseLeaf
        ? normalizedBase.replace(/[\\/][^\\/]+$/, '')
        : normalizedBase;
    return `${root}${separator}${relative}`;
  }

  function imageRawUrl(path) {
    const params = new URLSearchParams();
    params.set('path', path);
    params.set('allowOutsideWorkspace', 'true');
    const base =
      typeof window.__OPENCHAMBER_API_BASE_URL__ === 'string'
        ? window.__OPENCHAMBER_API_BASE_URL__.trim().replace(/\/+$/, '')
        : '';
    const prefix = base ? base.replace(/\/api$/i, '') : '';
    return `${prefix}/api/fs/raw?${params.toString()}`;
  }

  async function fetchImageBlob(path) {
    const headers = {};
    const runtimeHeaders = window.__OPENCHAMBER_RUNTIME_HEADERS__;
    if (runtimeHeaders && typeof runtimeHeaders === 'object') {
      for (const [key, value] of Object.entries(runtimeHeaders)) {
        if (typeof value === 'string' && value) headers[key] = value;
      }
    }
    const token = window.__OPENCHAMBER_CLIENT_TOKEN__;
    if (typeof token === 'string' && token.trim()) headers.Authorization = `Bearer ${token.trim()}`;
    const response = await fetch(imageRawUrl(path), {
      headers,
      credentials: 'same-origin',
      cache: 'no-store',
    });
    if (!response.ok) throw new Error(`image request failed: ${response.status}`);
    const type = response.headers.get('content-type') || '';
    if (type && !type.startsWith('image/')) throw new Error(`not an image: ${type}`);
    const length = Number(response.headers.get('content-length') || 0);
    if (length > IMAGE_MAX_BYTES) throw new Error('image too large');
    const blob = await response.blob();
    if (blob.size > IMAGE_MAX_BYTES) throw new Error('image too large');
    return blob;
  }

  async function buildThumb(path) {
    const blob = await fetchImageBlob(path);
    let bitmap = null;
    try {
      bitmap = await createImageBitmap(blob);
    } catch {
      // Some Chromium builds refuse tiny or unusual images here; the full blob
      // still renders through an <img>, so fall back to it instead of hiding.
      return { url: URL.createObjectURL(blob), blob };
    }
    const scale = Math.min(1, 320 / bitmap.width, 200 / bitmap.height);
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    canvas.getContext('2d').drawImage(bitmap, 0, 0, width, height);
    if (typeof bitmap.close === 'function') bitmap.close();
    const thumb = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.82));
    if (!thumb) return { url: URL.createObjectURL(blob), blob };
    return { url: URL.createObjectURL(thumb), blob: thumb };
  }

  function applyImageUrl(img, url) {
    if (!img.isConnected || img.getAttribute('data-och-image-url') === url) return;
    img.setAttribute('data-och-image-url', url);
    const thumb = img.closest('.och-img-thumb');
    if (thumb) {
      thumb.setAttribute('data-och-img-state', 'ready');
      thumb.removeAttribute('data-och-img-failed');
      const note = thumb.querySelector('.och-img-fail');
      if (note) note.remove();
    }
    img.src = url;
  }

  function markThumbFailed(img, error) {
    const thumb = img.closest('.och-img-thumb');
    if (!thumb) return;
    const reason = error ? String(error.message || error) : 'preview failed';
    // A file that no longer exists is not drawn at all; remember it so later
    // passes do not hammer the API for the same path.
    if (/\b404\b|not found|no such file/i.test(reason)) {
      const path = thumb.getAttribute('data-och-image-abs');
      if (path) imageMissing.add(path);
      const id = thumb.getAttribute('data-och-image-for');
      const row = id ? findImageRow(id) : null;
      thumb.remove();
      if (row) clearImageRow(row);
      return;
    }
    thumb.setAttribute('data-och-img-failed', '1');
    thumb.setAttribute('data-och-img-state', 'failed');
    if (error) thumb.setAttribute('data-och-img-error', reason);
    const path = thumb.getAttribute('data-och-image-abs') || '';
    thumb.title = `No preview: ${reason}${path ? `\n${path}` : ''}`;
    let note = thumb.querySelector('.och-img-fail');
    if (!note) {
      note = document.createElement('span');
      note.className = 'och-img-fail';
      thumb.append(note);
    }
    const code = /(\d{3})/.exec(reason)?.[1];
    note.textContent = code || (/too large/i.test(reason) ? 'big' : 'n/a');
  }

  function pumpImageQueue() {
    while (imageActive < IMAGE_FETCH_LIMIT && imageQueue.length) {
      const task = imageQueue.shift();
      imageActive += 1;
      Promise.resolve()
        .then(task)
        .catch(() => {})
        .finally(() => {
          imageActive -= 1;
          pumpImageQueue();
        });
    }
  }

  function trimImageCache() {
    if (imageCache.size <= IMAGE_CACHE_LIMIT) return;
    const inUse = new Set(
      [...document.querySelectorAll('img[data-och-image-url]')].map((img) => img.getAttribute('data-och-image-url')),
    );
    for (const [key, entry] of imageCache) {
      if (imageCache.size <= IMAGE_CACHE_LIMIT) break;
      if (entry.state === 'loading' || (entry.url && inUse.has(entry.url))) continue;
      imageCache.delete(key);
      if (entry.url) URL.revokeObjectURL(entry.url);
    }
  }

  function requestThumb(path, img) {
    let entry = imageCache.get(path);
    if (!entry) {
      entry = { state: 'loading', url: '', waiters: new Set() };
      imageCache.set(path, entry);
      imageQueue.push(async () => {
        try {
          const built = await buildThumb(path);
          entry.state = 'ready';
          entry.url = built.url;
          if (settings.keepThumbs && built.blob instanceof Blob) {
            idbPut(path, { blob: built.blob, savedAt: Date.now() });
          }
          for (const waiter of entry.waiters) applyImageUrl(waiter, built.url);
          entry.waiters.clear();
          trimImageCache();
        } catch (error) {
          if (settings.keepThumbs) {
            const saved = await idbGet(path);
            if (saved && saved.blob instanceof Blob) {
              const url = URL.createObjectURL(saved.blob);
              entry.state = 'ready';
              entry.url = url;
              for (const waiter of entry.waiters) applyImageUrl(waiter, url);
              entry.waiters.clear();
              return;
            }
          }
          entry.state = 'error';
          for (const waiter of entry.waiters) markThumbFailed(waiter, error);
          entry.waiters.clear();
        }
      });
      pumpImageQueue();
    }
    if (entry.state === 'ready') applyImageUrl(img, entry.url);
    else if (entry.state === 'loading') entry.waiters.add(img);
    else markThumbFailed(img);
  }

  function ensureImageObserver() {
    if (imageObserver || typeof IntersectionObserver !== 'function') return;
    imageObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const thumb = entry.target;
          imageObserver.unobserve(thumb);
          const img = thumb.querySelector('img');
          const path = thumb.getAttribute('data-och-image-abs');
          if (img && path) requestThumb(path, img);
        }
      },
      { rootMargin: '300px 0px' },
    );
  }

  async function requestLarge(panel, img, path) {
    if (panel.getAttribute('data-och-large-loading') === '1') return;
    if (panel.getAttribute('data-och-large-path') === path && img.getAttribute('src')) return;
    panel.setAttribute('data-och-large-path', path);
    panel.setAttribute('data-och-large-loading', '1');
    try {
      const blob = await fetchImageBlob(path);
      if (!panel.isConnected || panel.hidden) return;
      const url = URL.createObjectURL(blob);
      img.src = url;
      panel.setAttribute('data-och-large-url', url);
    } catch {
      img.removeAttribute('src');
    } finally {
      panel.removeAttribute('data-och-large-loading');
    }
  }

  // --- Fullscreen image view ------------------------------------------------
  // The inline preview is capped at 58vh; a click on it opens this layer. The
  // picture keeps its natural size when it fits the viewport, so a small image
  // is shown 1:1 instead of being stretched.
  let imageFull = null;

  function ensureImageFull() {
    if (imageFull && imageFull.isConnected) return imageFull;
    const overlay = document.createElement('div');
    overlay.className = 'och-img-full';
    overlay.setAttribute('data-och-image-full', '1');
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-label', 'Image preview');
    overlay.hidden = true;
    const img = document.createElement('img');
    img.alt = '';
    img.draggable = false;
    img.setAttribute('data-och-image-full-img', '1');
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'och-img-large-close och-img-full-close';
    close.setAttribute('data-och-image-full-close', '1');
    close.setAttribute('aria-label', 'Close fullscreen image');
    close.textContent = '\u00d7';
    const caption = document.createElement('span');
    caption.className = 'och-img-full-cap';
    caption.setAttribute('data-och-image-full-cap', '1');
    overlay.append(img, close, caption);
    overlay.addEventListener('click', (event) => {
      // Backdrop and the close button close it; the picture itself does not.
      if (event.target === img) return;
      closeImageFull();
    });
    img.addEventListener('load', () => {
      if (!img.naturalWidth) return;
      caption.textContent = `${img.naturalWidth} × ${img.naturalHeight}`;
    });
    document.body.append(overlay);
    imageFull = overlay;
    return overlay;
  }

  function openImageFull(src, title, ownerId) {
    if (!src) return;
    const overlay = ensureImageFull();
    const img = overlay.querySelector('img');
    const caption = overlay.querySelector('[data-och-image-full-cap]');
    if (caption) caption.textContent = '';
    img.src = src;
    img.title = title || '';
    if (ownerId) overlay.setAttribute('data-och-image-full-owner', ownerId);
    else overlay.removeAttribute('data-och-image-full-owner');
    overlay.hidden = false;
  }

  function closeImageFull(ownerId) {
    const overlay = imageFull;
    if (!overlay || overlay.hidden) return false;
    if (ownerId && overlay.getAttribute('data-och-image-full-owner') !== ownerId) return false;
    overlay.hidden = true;
    const img = overlay.querySelector('img');
    if (img) img.removeAttribute('src');
    overlay.removeAttribute('data-och-image-full-owner');
    return true;
  }

  function releaseLarge(panel) {
    closeImageFull(panel.getAttribute('data-och-image-panel'));
    const url = panel.getAttribute('data-och-large-url');
    if (url) {
      URL.revokeObjectURL(url);
      panel.removeAttribute('data-och-large-url');
    }
    panel.removeAttribute('data-och-large-path');
    const img = panel.querySelector('img');
    if (img) img.removeAttribute('src');
  }

  function createImageThumb(path) {
    const thumb = document.createElement('span');
    thumb.className = 'och-img-thumb';
    thumb.setAttribute('data-och-image-toggle', '1');
    thumb.setAttribute('data-och-image-abs', path);
    thumb.setAttribute('data-och-img-state', 'pending');
    thumb.setAttribute('tabindex', '0');
    thumb.setAttribute('aria-label', 'Preview image');
    thumb.setAttribute('aria-expanded', 'false');
    thumb.title = 'Preview image';
    const img = document.createElement('img');
    img.alt = '';
    img.decoding = 'async';
    img.loading = 'lazy';
    img.draggable = false;
    thumb.append(img);
    return thumb;
  }

  function createImagePanel(id, path) {
    const panel = document.createElement('div');
    panel.className = 'och-img-large';
    panel.setAttribute('data-och-image-panel', id);
    panel.hidden = true;
    panel.title = path;
    const close = document.createElement('span');
    close.className = 'och-img-large-close';
    close.setAttribute('data-och-image-close', '1');
    close.setAttribute('tabindex', '0');
    close.setAttribute('aria-label', 'Close image preview');
    close.textContent = '\u00d7';
    const img = document.createElement('img');
    img.alt = '';
    img.decoding = 'async';
    img.draggable = false;
    img.setAttribute('data-och-image-large', '1');
    panel.append(close, img);
    return panel;
  }

  function findImageRow(id) {
    if (!id) return null;
    for (const row of document.querySelectorAll('[data-och-image-id]')) {
      if (row.getAttribute('data-och-image-id') === id) return row;
    }
    return null;
  }

  function setImageOpen(row, open) {
    if (!row) return;
    const id = row.getAttribute('data-och-image-id');
    if (!id) return;
    const panel = document.querySelector(`[data-och-image-panel="${id}"]`);
    if (open) row.setAttribute('data-och-image-open', '1');
    else row.removeAttribute('data-och-image-open');
    if (panel) panel.hidden = !open;
    const thumb = imageThumbFor(row, id);
    if (thumb) {
      thumb.setAttribute('aria-expanded', open ? 'true' : 'false');
      if (open) {
        const img = thumb.querySelector('img');
        const path = thumb.getAttribute('data-och-image-abs');
        if (img && path) requestThumb(path, img);
      }
    }
    if (panel) {
      const large = panel.querySelector('img');
      const path = row.getAttribute('data-och-image-abs');
      if (open && large && path) requestLarge(panel, large, path);
      if (!open) releaseLarge(panel);
    }
  }

  function clearImageRow(row) {
    if (!row.hasAttribute('data-och-image-id')) return;
    const id = row.getAttribute('data-och-image-id');
    const thumb = imageThumbFor(row, id);
    if (thumb) {
      if (imageObserver) imageObserver.unobserve(thumb);
      thumb.remove();
    }
    if (id) {
      const panel = document.querySelector(`[data-och-image-panel="${id}"]`);
      if (panel) {
        releaseLarge(panel);
        panel.remove();
      }
    }
    row.removeAttribute('data-och-image-id');
    row.removeAttribute('data-och-image-path');
    row.removeAttribute('data-och-image-abs');
    row.removeAttribute('data-och-image-open');
    stripImageLane(row);
  }

  function decorateImageRow(row, info) {
    const part = readReactPart(row);
    const input = part && part.tool === 'read' && part.state && part.state.input ? part.state.input : null;
    const inputPath = input
      ? String(input.path || input.filePath || input.file || '').trim()
      : '';
    const directPath = parseImagePath(inputPath);
    let path =
      directPath ||
      parseImagePath(info.descSpan.getAttribute('title')) ||
      parseImagePath(info.descSpan.textContent);
    if (!path) {
      // The path may be split across nested elements (folder, slash, file), so
      // the row's concatenated text has line breaks the path regex rejects.
      for (const element of row.querySelectorAll('button, span, code, a, p')) {
        const text = plainText(element.textContent);
        if (!text || text.length > 400) continue;
        const candidate = parseImagePath(text);
        if (candidate) {
          path = candidate;
          break;
        }
      }
    }
    if (!path) {
      clearImageRow(row);
      return;
    }
    const absolute = directPath && isAbsolutePath(directPath) ? directPath : absoluteImagePath(path);
    if (!absolute) {
      clearImageRow(row);
      return;
    }
    // A file that is already known to be gone stays quiet: no box, no retry.
    if (imageMissing.has(absolute)) {
      clearImageRow(row);
      return;
    }
    let id = row.getAttribute('data-och-image-id');
    if (!id) {
      id = `och-image-${++imageSeq}`;
      row.setAttribute('data-och-image-id', id);
    }
    let thumb = imageThumbFor(row, id);
    let panel = document.querySelector(`[data-och-image-panel="${id}"]`);
    if (row.getAttribute('data-och-image-path') !== path) {
      if (thumb) thumb.remove();
      if (panel) {
        releaseLarge(panel);
        panel.remove();
      }
      thumb = null;
      panel = null;
      row.removeAttribute('data-och-image-open');
      row.setAttribute('data-och-image-path', path);
      row.setAttribute('data-och-image-abs', absolute);
    }
    // Picture left, two text lines right.
    decorateImageLane(row, info.descSpan, path);
    if (thumb && thumb.parentElement !== row) {
      thumb.remove();
      thumb = null;
    }
    if (!thumb) {
      thumb = createImageThumb(absolute);
      thumb.setAttribute('data-och-image-for', id);
      const anchor =
        info.descSpan && info.descSpan !== row && info.descSpan.parentElement === row
          ? info.descSpan
          : row.firstChild;
      row.insertBefore(thumb, anchor);
      ensureImageObserver();
      if (imageObserver) imageObserver.observe(thumb);
    } else if (thumb.getAttribute('data-och-image-abs') !== absolute) {
      thumb.setAttribute('data-och-image-abs', absolute);
      thumb.removeAttribute('data-och-img-failed');
      thumb.removeAttribute('data-och-img-error');
      thumb.removeAttribute('title');
      thumb.setAttribute('data-och-img-state', 'pending');
      thumb.querySelector('.och-img-fail')?.remove();
      const img = thumb.querySelector('img');
      if (img) {
        img.removeAttribute('src');
        img.removeAttribute('data-och-image-url');
      }
      if (imageObserver) imageObserver.observe(thumb);
    }
    if (!panel) panel = createImagePanel(id, path);
    if (panel.previousElementSibling !== row) row.after(panel);
    const open = row.getAttribute('data-och-image-open') === '1';
    panel.hidden = !open;
    thumb.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) {
      const large = panel.querySelector('img');
      if (large) requestLarge(panel, large, absolute);
    }
  }

  // --- Tool scan and interactions ------------------------------------------

  let lastToolScan = 0;
  let toolScanTimer = 0;

  function decorateToolRows(force) {
    const now = Date.now();
    const wait = 400 - (now - lastToolScan);
    if (!force && wait > 0) {
      if (!toolScanTimer) {
        toolScanTimer = window.setTimeout(() => {
          toolScanTimer = 0;
          lastToolScan = 0;
          schedule();
        }, wait + 20);
      }
      return;
    }
    lastToolScan = now;
    const rows = document.querySelectorAll(TOOL_ANY_SELECTOR);
    let index = 0;
    for (const row of rows) {
      index += 1;
      if (index > 800) break;
      try {
        const info = toolRowInfo(row);
        if (!info) {
          clearShellRow(row);
          clearImageRow(row);
          clearReadLines(row);
          continue;
        }
        // Shell rows in inline subagent groups are not interactive: leave the
        // app's own summary alone there.
        if (info.title === 'Shell' && row.getAttribute('role') === 'button') decorateShellRow(row, info);
        else clearShellRow(row);
        if (info.title === 'Read File') {
          decorateImageRow(row, info);
          decorateReadRow(row, info);
        } else {
          clearImageRow(row);
          clearReadLines(row);
        }
      } catch (error) {
        window.__ochChatTurns.toolError = error instanceof Error ? error.message : String(error);
      }
    }
    for (const panel of [...document.querySelectorAll('[data-och-shell-panel]')]) {
      const id = panel.getAttribute('data-och-shell-panel');
      const row = [...document.querySelectorAll('[data-och-shell-panelid]')].find(
        (candidate) => candidate.getAttribute('data-och-shell-panelid') === id,
      );
      if (!row || !row.isConnected || !row.hasAttribute('data-och-shell-row')) {
        panel.remove();
      }
    }
    for (const panel of [...document.querySelectorAll('[data-och-image-panel]')]) {
      const row = findImageRow(panel.getAttribute('data-och-image-panel'));
      if (!row || !row.isConnected) {
        releaseLarge(panel);
        panel.remove();
      }
    }
  }

  function onToolClick(event) {
    if (!(event.target instanceof Element)) return;

    const gear = event.target.closest('[data-och-img-gear]');
    if (gear) {
      event.preventDefault();
      event.stopPropagation();
      openImageSettings(gear);
      return;
    }
    if (imageMenu && !event.target.closest('.och-img-menu')) closeImageMenu();
    if (imageSettingsPanel && !event.target.closest('.och-img-settings')) closeImageSettings();

    const toggle = event.target.closest('[data-och-shell-toggle], .och-shell-line');
    if (toggle) {
      if (selectionInside(toggle)) return;
      const row = toggle.closest(TOOL_ROW_SELECTOR);
      if (!row) return;
      let sig = toggle.getAttribute('data-och-shell-sig');
      if (!sig) {
        const derived = shellFromRow(row);
        sig = derived?.sig || '';
        if (sig) toggle.setAttribute('data-och-shell-sig', sig);
      }
      if (!sig) return;
      const rowKey = shellRowKey(row);
      if (nativeToolExpanded(row)) {
        // The app's own tool content is open: let the row toggle close it.
        shellOpen.delete(rowKey);
        const openPanelId = row.getAttribute('data-och-shell-panelid');
        const openPanel = openPanelId
          ? document.querySelector(`[data-och-shell-panel="${openPanelId}"]`)
          : null;
        if (openPanel) openPanel.remove();
        toggle.setAttribute('aria-expanded', 'false');
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      let panelId = row.getAttribute('data-och-shell-panelid');
      let panel = panelId ? document.querySelector(`[data-och-shell-panel="${panelId}"]`) : null;
      const open = !shellOpen.has(rowKey);
      if (open) shellOpen.add(rowKey);
      else shellOpen.delete(rowKey);
      if (open && !panel) {
        const derived = shellFromRow(row);
        if (derived) {
          if (!panelId) {
            panelId = `och-shell-${++shellSeq}`;
            row.setAttribute('data-och-shell-panelid', panelId);
          }
          panel = createShellPanel(derived.shell, shellOutput(derived.part));
          panel.setAttribute('data-och-shell-panel', panelId);
          row.after(panel);
        }
      }
      if (panel) panel.hidden = !open;
      toggle.setAttribute('aria-expanded', String(open));
      return;
    }

    const shellPanel = event.target.closest('[data-och-shell-panel]');
    if (shellPanel) {
      event.stopPropagation();
      return;
    }

    const imageToggle = event.target.closest('[data-och-image-toggle]');
    if (imageToggle) {
      event.preventDefault();
      event.stopPropagation();
      if (selectionInside(imageToggle)) return;
      if (imageToggle.getAttribute('data-och-img-failed') === '1') return;
      const owner = imageToggle.getAttribute('data-och-image-for');
      const row = (owner && findImageRow(owner)) || imageToggle.closest(TOOL_ANY_SELECTOR);
      if (row) setImageOpen(row, row.getAttribute('data-och-image-open') !== '1');
      return;
    }

    const close = event.target.closest('[data-och-image-close]');
    if (close) {
      event.preventDefault();
      event.stopPropagation();
      const panel = close.closest('[data-och-image-panel]');
      if (panel) setImageOpen(findImageRow(panel.getAttribute('data-och-image-panel')), false);
      return;
    }

    const large = event.target.closest('[data-och-image-large]');
    if (large) {
      event.preventDefault();
      event.stopPropagation();
      if (selectionInside(large)) return;
      const panel = large.closest('[data-och-image-panel]');
      const owner = panel ? panel.getAttribute('data-och-image-panel') : '';
      if (large.getAttribute('src')) openImageFull(large.getAttribute('src'), panel?.title || '', owner);
    }
  }

  function onToolPointerDown(event) {
    if (!(event.target instanceof Element)) return;
    if (
      event.target.closest(
        '[data-och-shell-toggle], [data-och-shell-panel], [data-och-image-toggle], [data-och-image-close], [data-och-image-large]',
      )
    ) {
      event.stopPropagation();
    }
  }

  function onToolKeyDown(event) {
    if (event.key === 'Escape') {
      if (closeImageFull()) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      closeImageMenu();
      closeImageSettings();
      return;
    }
    if (event.key !== 'Enter' && event.key !== ' ') return;
    if (!(event.target instanceof Element)) return;

    const shellToggle = event.target.closest('[data-och-shell-toggle]');
    if (shellToggle) {
      event.preventDefault();
      event.stopPropagation();
      shellToggle.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      return;
    }

    const imageToggle = event.target.closest('[data-och-image-toggle]');
    if (imageToggle) {
      event.preventDefault();
      event.stopPropagation();
      const owner = imageToggle.getAttribute('data-och-image-for');
      const row = (owner && findImageRow(owner)) || imageToggle.closest(TOOL_ANY_SELECTOR);
      if (row) setImageOpen(row, row.getAttribute('data-och-image-open') !== '1');
      return;
    }

    const close = event.target.closest('[data-och-image-close]');
    if (close) {
      event.preventDefault();
      event.stopPropagation();
      const panel = close.closest('[data-och-image-panel]');
      if (panel) setImageOpen(findImageRow(panel.getAttribute('data-och-image-panel')), false);
    }
  }


  function ensureAll() {
    try {
      runEnsureAll();
    } catch (error) {
      window.__ochChatTurns.error = error instanceof Error ? error.message : String(error);
    }
    void ensureClientStats();
  }

  function runEnsureAll() {
    const rows = document.querySelectorAll(ROW_SELECTOR);
    let applied = 0;
    for (const row of rows) {
      const key = row.getAttribute('data-row-key') || '';
      if (!key.startsWith('fold:')) continue;
      const rowTurn = key.slice(5);
      const turnId = turns[rowTurn] ? rowTurn : aliases[rowTurn];
      const local = clientTurnFor(rowTurn) || clientTurnFor(turnId);
      const stats = local || (turnId ? turns[turnId] : null);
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
    try {
      decorateToolRows(false);
    } catch (error) {
      window.__ochChatTurns.toolError = error instanceof Error ? error.message : String(error);
    }
    window.__ochChatTurns = {
      mounted: true,
      turns: Object.keys(turns).length,
      applied,
      at: Date.now(),
      error: window.__ochChatTurns?.error ?? null,
      toolError: window.__ochChatTurns?.toolError ?? null,
    };
  }

  // A background or minimized window gets no animation frames, so the first
  // pass over rows that mount late would never run. A timer still fires there.
  function schedule() {
    if (scanTimer) return;
    scanTimer = window.setTimeout(() => {
      scanTimer = 0;
      ensureAll();
    }, 90);
  }

  async function load(force) {
    if (loading) return;
    if (!force && Date.now() - fetchedAt < REFRESH_MS - 5000) return;
    loading = true;
    let timedOut = 0;
    try {
      const controller = new AbortController();
      timedOut = window.setTimeout(() => controller.abort(), 8000);
      const response = await fetch(`${STATS_URL}?t=${Date.now()}`, {
        cache: 'no-store',
        signal: controller.signal,
      });
      if (!response.ok) {
        // A 404 while the snapshot is being written must not wipe good data.
        if (response.status === 404 && !Object.keys(turns).length) {
          turns = {};
          aliases = {};
          generatedAt = 0;
          window.__ochChatTurns.error = 'stats file missing';
          ensureAll();
        }
        scheduleRetry();
        return;
      }
      const payload = await response.json();
      turns = payload.turns || {};
      aliases = payload.aliases || {};
      generatedAt = Number(payload.generatedAt) || Date.now();
      fetchedAt = Date.now();
      window.__ochChatTurns.error = null;
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = 0;
      }
      ensureAll();
    } catch (error) {
      window.__ochChatTurns.error = error instanceof Error ? error.message : String(error);
      scheduleRetry();
    } finally {
      clearTimeout(timedOut);
      loading = false;
    }
  }

  // The first fetch can lose a race with the app's own startup; one retry beats
  // waiting two minutes for the interval.
  function scheduleRetry() {
    if (retryTimer) return;
    retryTimer = window.setTimeout(() => {
      retryTimer = 0;
      load(true);
    }, 15000);
  }

  function start() {
    document.addEventListener('click', onToolClick, true);    document.addEventListener('pointerdown', onToolPointerDown, true);
    document.addEventListener('keydown', onToolKeyDown, true);
    document.addEventListener('contextmenu', (event) => {
      if (!(event.target instanceof Element)) return;
      const target = event.target.closest('.och-img-thumb, .och-img-path');
      if (!target) {
        closeImageMenu();
        return;
      }
      const path =
        target.getAttribute('data-och-image-abs') || (target.textContent || '').trim();
      if (!path || !IMAGE_EXT_RE.test(path)) return;
      event.preventDefault();
      event.stopPropagation();
      openImageMenu(event.clientX, event.clientY, path);
    }, true);
    // Coming back from a minimized window: rows mounted while it was throttled
    // still need their pass.
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) schedule();
    });
    window.addEventListener('focus', schedule);
    ensureImageObserver();
    applyThumbVars();
    if (settings.keepThumbs) idbPrune(Number(settings.thumbDays) || 0);
    load(true);
    setInterval(() => load(false), REFRESH_MS);
    observer = new MutationObserver(schedule);
    observer.observe(document.body, { childList: true, subtree: true });
    window.addEventListener('resize', schedule);
    window.addEventListener('scroll', schedule, true);
    // A re-render can drop our nodes without a mutation we catch in time, and
    // a missed pass used to mean "native until reload". A cheap heartbeat
    // re-applies the line within a couple of seconds.
    setInterval(() => schedule(), 2000);
    // A live turn's duration and counters move every second; recompute from the
    // cached messages instead of waiting for the next network round.
    setInterval(() => {
      if (!hasLiveClientTurn()) return;
      rebuildClientTurns();
      schedule();
    }, CLIENT_LIVE_TICK_MS);
    schedule();
  }

  if (document.body) start();
  else document.addEventListener('DOMContentLoaded', start, { once: true });
})();



