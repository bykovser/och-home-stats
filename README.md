# och-home-stats

Cost, activity and LLM-timing strip on OpenChamber's **new-session** screen, plus one stats line per chat turn.

![home stats](docs/home-stats.jpg)

![turn line](docs/chat-turn.jpg)

![shell row](docs/shell-row.jpg)

## What it shows

- **New-session screen** (`Ctrl+N`): cost today / 7 days / 30 days, cache-hit share, all-time cost and tokens, 7-day TTFT, generation speed, average model step, and a 52-week activity heatmap (wider than the card: Shift+wheel slides it, no scrollbar).
- **Chat turn line**: OpenChamber folds a turn's activity (Settings -> Chat -> Activity -> Collapsed); this patch replaces the generic "Activity" label with `time · steps · thinking · words · compactions · tokens · tools · code · web · memory (brain) · images · vision (eye) · searches · created · +A -B · read lines in files · failed`. Click the row to expand the original thinking/shell/tool rows. Works in the main window and in a chat opened in its own window (`mini-chat.html`).
- **Shell rows**: a shell call collapses to a semantic line such as `node · check public/chat-turns.js · +2`, with known UTF-8/setup prefixes stripped and simple `$f = "..."` variables resolved to their paths. Click the line for the full raw command, a numbered cleaned list and `UTF-8 setup hidden`; `[IO.File]::...`, `[int]` and other real bracket syntax stay untouched. Complex here-strings fall back to the raw command instead of guessing.
- **Image previews**: Read File rows for `jpg/png/webp/gif/avif/bmp` turn into one line: a 96×54 thumbnail on the left, the path on the right, with the "Read File" label and tool icons hidden; click the thumbnail for an inline preview (up to 720 px wide / 58vh tall) and click the preview for a fullscreen view — the picture keeps its natural size when it fits the screen (1:1, no stretching) and shrinks to 92vw × 92vh otherwise; ×, a click on the backdrop or Esc closes it. Missing files are not drawn at all and keep the native row (known 404s are remembered and not retried). Bytes are fetched lazily (only when a thumbnail is visible or opened), downscaled for the thumbnail, capped at 12 MB and two parallel requests, so a long chat does not fetch every screenshot at once. Requests carry the app's runtime headers and client token. A file that is unreadable for another reason shows a small `401`/`big` chip whose tooltip names the reason and the path.
- **Day details**: click a heatmap square for date, cost, steps, TTFT, speed, generated tokens and the day's sessions (title, cost, steps; top 8 plus "+N more"). Click a session row to open it; drag it into the composer to insert its title. Empty days say "No activity".
- **Wider sidebar hover**: with the left sidebar hidden, OpenChamber opens it when the pointer is within 18 px of the left edge; `collect.mjs` rewrites that constant to `×3` (54 px) in the minified `assets/main-*.js`, found by code shape so it survives minifier renames. The factor is `PEEK_EDGE_FACTOR` in `collect.mjs`; re-running the collector retunes it in place. A reload is needed for it to take effect.
- **Currency**: Settings → Currency converts every cost from the USD values the database stores. Rates are fetched by the collector at most every 6 hours from `open.er-api.com` (fallbacks: `frankfurter.app`, then `fawazahmed0` on jsDelivr), cached in `home-stats-data.json` under `fx`, and reused when the network or the API is down. The page itself makes no external requests, so no CORS or web-access permission is involved.
- **Balance**: the remaining DeepSeek balance, large above the all-time total, converted into the currency picked in Settings (the provider bills in CNY). The collector reads the key from OpenCode's `credential` table (it never leaves the machine and never enters the snapshot), calls `api.deepseek.com/user/balance` at most every 10 minutes and stores only the numbers. Hidden when the provider gives no balance or the option is off in Settings.
- **Settings**: bold `Settings` button on the new-session screen (Cost card, all-time block, timings, heatmap, card min-height, currency), and a gear on every turn line (segments to show, font/time/icon sizes).
- **Scope**: all projects, read-only from `~/.local/share/opencode/opencode.db`. Aggregate numbers plus session titles in the day popover; no prompts, no message text, no credentials.

Open `presentation.html` for the pitch page with embedded screenshots (local-only; it is gitignored because of the embedded images).

## Why this is a shell patch, not an extension

OpenChamber SDK 2.8.1 exposes extensions only as `panel`, `page`, `statusSection`, `blocks`, `actions` and `commands`. There is no contribution slot for the new-session screen or the chat activity row, so an official extension cannot render there. This project injects two script tags into `web-dist/index.html` and copies the scripts and snapshots next to it. A chat opened in its own window loads a separate document (`mini-chat.html`), so the collector adds the chat-rows tag there too; the cost card stays out of that narrow window.

## Install (Windows)

Requirements: OpenChamber Electron 2.8.x launched at least once, Node.js 22.5+ on `PATH` (`node:sqlite`).

```powershell
powershell -ExecutionPolicy Bypass -File <path>\och-home-stats\install.ps1
```

If OpenChamber is installed outside `%LOCALAPPDATA%\Programs\@openchamberelectron`, pass `-WebDist <...\resources\web-dist>`.

Then:

1. `Settings -> Chat -> Activity -> Collapsed` — required for the turn line (native fold).
2. Hard-reload the window: `Ctrl+Shift+R`.
3. Check `%USERPROFILE%\.dsh\home-stats\collect.log` for `ok (v2) ... turns=...`.

The installer writes `home-stats.js`, `chat-turns.js`, `home-stats-data.json`, `home-stats-turns.json` into `web-dist`, adds both script tags, and creates the scheduled task `dsh-och-home-stats`, which re-runs `collect.mjs` every minute through `wscript.exe` + `run-hidden.vbs` (no console window). The task also repairs the files and tags after an OpenChamber update replaces `web-dist`.

Uninstall:

```powershell
powershell -ExecutionPolicy Bypass -File <path>\och-home-stats\uninstall.ps1
```

It also removes the tag from `mini-chat.html` and restores the app's original 18 px sidebar hover strip in the minified bundle.

## Data

- `session_message`: duration, model steps, tokens, cost per turn.
- `session_part`: tool names, words, created files, `+/−` from edit patches, read lines, searches; nested tools inside an `execute` script are counted too.
- Older OpenCode 1.x databases (`message` table) are detected; tool-level details need the `part` table.
- Turn stats are written for the most recent 2000 turns.

## Settings location

Both panels keep their state in `localStorage` of the OpenChamber webview: `och-home-stats-settings-v1` (home cards) and `och-turn-stats-settings-v2` (turn line).

**Portable copy:** open the new-session screen (`Ctrl+N`) -> **Settings** -> **Export**; the file `och-interface-settings.json` contains both keys. **Import** on another machine reads it back and reloads. A ready-to-share copy with defaults is in [`settings/och-interface-settings.json`](settings/och-interface-settings.json); details in [`settings/README.md`](settings/README.md).

## Dev preview

```powershell
node server.mjs
```
- <http://127.0.0.1:47821/demo> — widget preview with real data
- <http://127.0.0.1:47821/demo-desktop> — desktop draft mock
- <http://127.0.0.1:47821/icons> — SVG icon pack (atom at 0.6 / 0.8 / 1.0)
- <http://127.0.0.1:47821/presentation> — pitch page

## Tests

```powershell
node --test
```

Covers the shell-command classifier and the `index.html` script-tag patcher; no database or app needed.

## Files

| File | Purpose |
| --- | --- |
| `stats.mjs` | read-only DB aggregation for the new-session widget |
| `turns.mjs` | read-only per-turn activity aggregation |
| `collect.mjs` | writes both snapshots and patches `web-dist` |
| `public/home-stats.js` | new-session widget (shadow DOM) + settings |
| `public/chat-turns.js` | turn line, settings panel, SVG icons |
| `settings/och-interface-settings.json` | portable home + turn-line settings |
| `settings/README.md` | export/import instructions for another machine or agent |
| `public/icon-pack.html` | SVG icon pack (`/icons`) |
| `public/demo.html`, `public/demo-desktop.html` | standalone previews |
| `server.mjs` | dev server only; not installed |
| `run-hidden.vbs` | starts the collector with no console window |
| `install.ps1`, `uninstall.ps1` | scheduled task + files lifecycle |

## Known limits

- Tested on OpenChamber 2.8.1 / OpenCode 2.x. Older builds may lack the fold row (`data-row-key="fold:<turnId>"`) — the chat patch then does nothing while the new-session widget keeps working.
- Older OpenChamber DOM without `[data-composer-bound]` / `data-prompt-history-search-owner` mounts the widget above the draft heading without the top/bottom pinning.
- Shell row: the full command is read from the React part; if that internal lookup fails (another React version), the line falls back to the app's 120-character preview and the panel marks it as truncated. Complex here-strings are never split.
- Image rows need an absolute path in the `read` input or a working `lastDirectory` for relative paths. Files over 12 MB and non-raster formats are skipped.
- Settings are per webview profile; they do not sync between machines.
- No npm dependencies: Node built-ins, PowerShell and Task Scheduler only.
