# Portable interface settings

Both custom panels keep their state in the OpenChamber webview `localStorage`:

| Key | What it controls |
| --- | --- |
| `och-home-stats-settings-v1` | Home cards: Cost, all-time block, timings, heatmap |
| `och-turn-stats-settings-v2` | Turn line segments, font, time font, icon size |

`och-interface-settings.json` is a portable snapshot of both keys. It uses the
current defaults; export from the app to capture your own values.

## Export from OpenChamber

1. Open the new-session screen (`Ctrl+N`).
2. Click **Settings**.
3. Click **Export** — the browser downloads `och-interface-settings.json`.

The file includes both the home and turn-line settings.

## Import on another machine or for another agent

1. Open the new-session screen (`Ctrl+N`).
2. Click **Settings**.
3. Click **Import** and choose `och-interface-settings.json`.
4. The page reloads with the imported values.

Or paste this in the webview DevTools console:

```js
const payload = {
  "och-home-stats-settings-v1": { cost: true, allTime: true, timings: true, activity: true },
  "och-turn-stats-settings-v2": {
    show: { duration: true, tokens: true, words: true, steps: true, thinking: true, tools: true, code: true, web: true, memory: true, images: true, searches: true, created: true, diff: true, read: true, failed: true },
    font: 15,
    timeFont: 17,
    icon: 16
  }
};
for (const [key, value] of Object.entries(payload)) {
  localStorage.setItem(key, JSON.stringify(value));
}
location.reload();
```

Settings are per webview profile; they do not sync between machines by themselves.
