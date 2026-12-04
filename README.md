# och-home-stats

Cost, activity and LLM timings on OpenChamber's new-session screen, plus one stats line per chat turn.

![home stats](docs/home-stats.jpg?v=4)

![turn line](docs/chat-turn.jpg?v=4)

![shell row](docs/shell-row.jpg)

## What it does

- **New-session screen**: cost today, 7 and 30 days, cache hit rate, all-time cost and tokens, 7-day TTFT, generation speed, average step, and a 52-week activity heatmap. A taller card gives the day squares more room.
- **Balance**: the remaining DeepSeek balance above the all-time total, in the picked currency.
- **Turn line**: replaces the collapsed "Activity" label with `time · steps · thinking · words · compactions · tokens · tools · code · web · memory · images · vision · searches · created · +A -B · read · failed`. Counts sit in pairs around their symbol, `5 <think> 5742` and `1 <compact> 23k`. Click the row for the native details.
- **Shell rows**: a shell call becomes `node · check public/chat-turns.js · +2` with an `output N` pill; click for the raw command, a cleaned list and the command's output.
- **Image previews**: Read File rows show a thumbnail and the path. Click for an inline preview, click again for fullscreen; an image smaller than the screen opens at 1:1. Right-click for Open, Reveal or Copy path. Missing files draw nothing.
- **Read rows**: a text read shows how many lines came back, `Read File app.js · 128 lines`; image reads keep the thumbnail instead.
- **Day details**: click a heatmap square for date, cost, steps, TTFT, speed, tokens and the day's sessions.
- **Currency**: costs stay USD in the database; the widget converts them with rates cached for six hours.
- **Scope**: all projects, read-only. Aggregate numbers and session titles only; no prompts, no message text, no credentials.

## Why a shell patch

OpenChamber SDK 2.8.x has no slot for the new-session screen or the chat activity row, so `collect.mjs` injects two script tags into `web-dist` and copies the widget next to them. A detached chat window loads `mini-chat.html`, so it gets the chat-row tag too.

## Install (Windows)

Requires OpenChamber Electron 2.8.x opened once and Node 22.13+ (`node:sqlite`).

```powershell
powershell -ExecutionPolicy Bypass -File <path>\och-home-stats\install.ps1
```

If OpenChamber is installed outside `%LOCALAPPDATA%\Programs\@openchamberelectron`, pass `-WebDist <...\resources\web-dist>`.

1. `Settings -> Chat -> Activity -> Collapsed` — the turn line needs the native fold.
2. Hard-reload the window: `Ctrl+Shift+R`.
3. Check `%USERPROFILE%\.dsh\home-stats\collect.log` for `ok (v2) ... turns=...`.

The installer copies the widget, the snapshots and both scripts into `web-dist`, adds the tags, and registers the task `dsh-och-home-stats`. The task runs `collect.mjs` every minute through `wscript.exe` and `run-hidden.vbs` (no console), repairs the files after an OpenChamber update, and stops a run after five minutes.

Uninstall:

```powershell
powershell -ExecutionPolicy Bypass -File <path>\och-home-stats\uninstall.ps1
```

It also removes the tag from `mini-chat.html` and restores the app's original 18 px sidebar hover strip.

## Data

- `session_message`: duration, model steps, tokens, cost per turn.
- `session_part`: tool names, words, created files, `+/−` from edit patches, read lines, searches; nested tools inside `execute` are counted too.
- Older OpenCode 1.x databases (`message` table) are detected; tool-level details need the `part` table.
- Turn stats cover the latest 2000 turns.
- The line is built from `/api/session/<id>/message` for the window's session and recomputed while a turn runs; the collector snapshot is the fallback for rows outside the loaded pages.

## Settings

Both panels keep state in `localStorage` of the OpenChamber webview: `och-home-stats-settings-v1` (home cards) and `och-turn-stats-settings-v2` (turn line). Reset from each panel's own settings.

## Dev preview

```powershell
node server.mjs
```

- <http://127.0.0.1:47821/demo> — widget preview with real data
- <http://127.0.0.1:47821/demo-desktop> — desktop draft mock
- <http://127.0.0.1:47821/icons> — SVG icon pack (atom at 0.6 / 0.8 / 1.0)
- <http://127.0.0.1:47821/presentation> — pitch page (local only, gitignored)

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
| `lib/shell-classify.mjs` | shell-command classifier used by the collector and its tests |
| `lib/html-patch.mjs` | script-tag injection and refresh for `index.html` and `mini-chat.html` |
| `public/home-stats.js` | new-session widget (shadow DOM) and settings |
| `public/chat-turns.js` | turn line, live stats engine, settings panel, SVG icons |
| `public/icon-pack.html` | SVG icon pack (`/icons`) |
| `public/demo.html`, `public/demo-desktop.html` | standalone previews |
| `test/` | `node --test` suite |
| `server.mjs` | dev server only; not installed |
| `run-hidden.vbs` | generated by the installer; starts the collector without a console |
| `install.ps1`, `uninstall.ps1` | scheduled task and files lifecycle |

## Known limits

- Tested on OpenChamber 2.8.x / OpenCode 2.x. Older builds may lack the fold row (`data-row-key="fold:<turnId>"`); the chat patch then does nothing while the new-session widget keeps working.
- Older OpenChamber DOM without `[data-composer-bound]` or `data-prompt-history-search-owner` mounts the widget above the draft heading without the top and bottom pinning.
- Shell rows read the full command from React internals; if that lookup fails, the row falls back to the app's 120-character preview and the panel marks it as truncated.
- Image rows need an absolute path in the `read` input or a working `lastDirectory` for relative paths. Files over 12 MB and non-raster formats are skipped.
- Settings are per webview profile; they do not sync between machines.
- No npm dependencies: Node built-ins, PowerShell and Task Scheduler only.
