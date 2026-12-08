# Diagnostics mode

Off by default. When on, the scorer app writes one JSON line per observation:
page loads and reloads, window and layout sizes, layout jumps, dialogs, clicks,
scorer actions and their database transactions. The aim is to explain a
scoreboard that pulses bigger and smaller, a dialog that flashes the wrong
content, or a reload, from the log alone.

Code: `frontend/src/diagnostics/` (page) and `frontend/src-tauri/src/diagnostics.rs`
(desktop sink and native window events).

## The technical log (always on) and "Send to support"

Owner, 2026-12-08: "a technical log that logs every button, click, press etc
for debugging reasons"; always on for signed-in devices, "Send to support" on
every device, both kept 90 days on the server, only for finding and fixing
bugs (privacy 1.34; data map 4.19).

- **Light level.** With diagnostics mode off, the scorer app (`main.jsx`) and
  OpenVolley's manager (`manager-main.jsx`) record only the light kinds
  (`recorder.js` `LIGHT_KINDS`): `ui.click`, `ui.key`, `dialog.open`,
  `dialog.close`, `action.*`, `page.load|hide|show|reload_request|error|rejection|resource_error`.
  The watchers run without the service worker, geometry, CSS, box and engine
  observers (`installWatchers({ light: true })`). The lines go to the same
  device store as diagnostics mode (ring or files, below). Switching
  diagnostics mode on replaces the light level with the full one (a new
  `sid`); off brings the light level back.
- **Background upload** (`upload.js`, signed-in devices only): every light
  line (at either level) goes into a queue (IndexedDB `openvolley-click-queue`,
  at most 5,000 lines) while a session is stored, and to `POST /api/click-log`
  every 60 s, at 200 lines and on page hide (`fetch` keepalive). Offline, 429
  or 5xx: again later, the wait doubling up to 30 minutes. Signed out: the
  queue is emptied (also by `clearLocalAccountData`); another account's lines
  are dropped. The server (`backend/lib/supportLogs.js`) takes the light kinds
  only, masks `d` again, keeps a line once (account, `sid`, `seq`) and drops
  lines older than 90 days. Admins read them in the manager's Activity tab
  ("What": taps and screens, or everything with them).
- **Send to support** (`support.js`, `DiagnosticsSection.jsx`; Options › Logs,
  the manager's header › Logs): the newest 20,000 lines / 3 MiB of the
  device's log (`diagnosticsText()`: the ring's lines, or the desktop app's
  newest 2 days of files by `diagnostics_read`) with an optional note to
  `POST /api/support/logs`, signed in or not; the answer is a reference to
  quote (`K7QF-3MXA`). Super admins download it in the Errors tab › Support
  logs (audited).

Not covered: OpenBeach's manager and its scorer app (another repository), the
referee, bench and livescore apps, and the desktop pop-up windows' own lines
(they go into the scoretable's file at full level only, and are never uploaded).

## Switching it on

| How | Scope |
| --- | --- |
| `OPENVOLLEY_DIAGNOSTICS=1 openvolley-escoresheet` (desktop app) | this run, from the first script on (Rust runs `window.__OV_DIAGNOSTICS__ = 'env'` before the page) |
| Options > Logs > Diagnostics mode (the manager: header > Logs) | this device, until switched off (localStorage `ov.diagnostics`) |
| `?diag=1` in the URL | this tab, until `?diag=0` (`?diag=0` also overrides the other two) |

The React commit counts and the `db.*` lines need diagnostics to be on when the
page loads. Switching it on in Options starts everything else at once.

## Where the lines go

- **Desktop app (Tauri, OpenVolley and OpenBeach):**
  `<log dir>/diagnostics-YYYY-MM-DD.jsonl` (UTC date), next to `desktop.log`
  and `activity-*.jsonl`. On Linux the log dir is `~/.local/share/OpenVolley/logs`,
  on Windows `%APPDATA%\OpenVolley\logs`, on macOS `~/Library/Logs/OpenVolley`
  (OpenBeach: the same with `OpenBeach`, e.g. `~/.local/share/OpenBeach/logs`;
  OpenBeach 2.0.1 and older wrote into OpenVolley's folder on Linux and Windows,
  and those older files stay there). `OPENVOLLEY_LOG_DIR` overrides it.
  A day's file stops at 20 MB, and a `diag.capped` line marks the cut. 7 files are kept.
  "Open log folder" in Options opens it.
  Only the scoretable window may write it. The app's pop-up windows (the
  scoresheet, a referee view opened from the scoretable) send their lines to
  the scoretable over a BroadcastChannel, and it writes them into the same file,
  redacted again and tagged `"win":"popup-<n>"` and `"page":"scoresheet"` (or
  `referee`). A pop-up keeps up to 2,000 lines while the scoretable is not
  recording, and a `diag.dropped` line (`d.where: "popup"`) counts what it had to drop
  (`src/diagnostics/popupForward.js`). A page asks the app which window it is
  in (an empty `diagnostics_append`: refused means a pop-up), because on Linux
  a pop-up's own Tauri metadata names the scoretable's window, `main`.
- **Browser and Android:** an IndexedDB ring buffer (`openvolley-diagnostics`,
  50,000 lines, 7 days). Use Options > Logs > Export diagnostics to save it as a `.jsonl` file.

## Line format

```
{"ts":"2026-10-08T12:34:56.789Z","m":15234.5,"sid":"k3f9a2","seq":42,"src":"page","k":"geo.jump","a":7,"d":{...}}
```

| Field | Meaning |
| --- | --- |
| `ts` | wall clock, UTC |
| `m` | monotonic ms: `performance.now()` of this page load (page), or ms since the process started (native) |
| `sid` | page load id. A new `sid` means a new load. Native lines have none |
| `seq` | line number within the page load |
| `src` | `page` or `native` |
| `k` | kind (see below) |
| `a` | number of the user action (click or key) this line follows, counted per load. 0 means before any action |
| `d` | data, redacted |
| `win`, `page` | only on a desktop pop-up window's lines: its window label (`popup-<n>`) and page (`scoresheet`, `referee`). The scoretable's lines have neither |

Many `d` objects carry `after: {a, ms}`, which is the last user action and how long ago it was.
`geo.*` lines also carry `state: {k, ms}`, which is the last line that changed the screen
(`action.commit`, `action.ui`, `lq.emit`, `dialog.*`, `css.vars`, `geo.window`) and how long ago it was.

### Kinds

| Kind | What |
| --- | --- |
| `page.load` | every load: `nav` (navigate / reload / back_forward), `prev` (the reason the app gave for reloading, null when the app did not ask), version, platform, engine (from the UA), screen, window, dpr, `sw` (a service worker controls the page) |
| `page.reload_request` | the app is about to reload or navigate: `reason`, `how`, `url` (no query). Every app-initiated reload goes through `reloadWithReason()` |
| `page.hide` / `page.show` / `page.beforeunload` / `page.visibility` / `page.freeze` / `page.resume` / `page.focus` / `page.online` | lifecycle |
| `page.error` / `page.rejection` / `page.resource_error` | uncaught errors, unhandled rejections, failed resources |
| `sw.registration` / `sw.updatefound` / `sw.state` / `sw.controllerchange` | service worker |
| `geo.window` | window inner/outer size, dpr, visual viewport (size, scale, offset) |
| `geo.box` | a watched box changed size: `el` (`root`, `scoreboard`, `content`, `court`, `rally`, `toolbar`, `header`, `dialog`, any `[data-diag]`, plus `#n`), `w`, `h`, `from` |
| `geo.jump` | a box went back to an earlier size within 500 ms: `size`, `via` (the sizes in between), `ms` |
| `geo.dpr` / `geo.fullscreen` / `geo.orientation` | zoom or screen change, fullscreen, orientation |
| `css.vars` | `<html>` inline custom properties (`--scale-factor`, `--vmin-base`, ...), root font size, `<body>` classes: what changed |
| `dialog.open` / `dialog.content` / `dialog.close` | every `[role=dialog]` / `[role=alertdialog]`: `id`, `title` (heading or label, redacted), `hash` of its text, `ms` open, `flash` (closed within 400 ms) |
| `ui.click` / `ui.key` | user actions: element `id` (data-testid, data-help-id, id, or aria-label / title without digits; for a button or link without any of these, its caption when it has no digit, e.g. `Confirm time-out` / `Cancel`; never a field's or a row's text), `role`, `dialog`. Keys typed into fields are not recorded |
| `action.start` / `action.commit` / `action.ui` / `action.drop` / `action.fail` | scorer actions (`useScorerActions`): `key` (`point`, `timeout`, `substitution`, ...), commit ms, `gen`, the number of screen changes and effects. `action.ui` is the moment the action's dialogs are applied |
| `lq.emit` / `lq.fallback` | the scoreboard live query delivered a result (`gen`) / gave up waiting for it |
| `db.tx_start` / `db.tx` / `db.reads` | read-write Dexie transactions (tables, ms, outcome). Read-only ones are summed per user action |
| `react.commits` | scoreboard renders per user action: `commits`, `ms` (sum), `maxMs` |
| `perf.longtask` / `perf.layoutshift` | only where the engine has them (Chromium, not WebKitGTK) |
| `diag.capabilities` / `diag.dropped` / `diag.capped` / `diag.stop` | what this engine supports, lines dropped at the buffer or day cap |
| `native.start` | desktop: app, version, OS, arch, WebKitGTK/WebView2 version, desktop session (e.g. `KDE wayland`) |
| `native.window` / `native.resized` / `native.scale` / `native.focus` / `native.theme` / `native.close_requested` | desktop window events, physical pixels |
| `native.page_load_started` / `native.page_load_finished` | the webview (re)loading the scoretable, URL without the query |

## Reading it

Page lines are written about once a second, so in the file they can come after
native lines that happened later: sort by `ts`. The lines a page had not
written yet when it went away (a reload) are also kept in the tab's
sessionStorage and written again by the next load, so a few lines around a
reload can appear twice: the same `sid` and `seq`. The first recipe gives one
time-ordered copy of everything.

```sh
cd ~/.local/share/OpenVolley/logs
# everything once, in time order (page lines by sid + seq, native lines as they are)
jq -cs 'unique_by(if .sid then [.sid, .seq] else [.ts, .k, .m] end) | sort_by(.ts) | .[]' diagnostics-*.jsonl > all.jsonl
# loads and why
jq -c 'select(.k=="page.load" or .k=="page.reload_request" or (.k|startswith("native.page_load")))' diagnostics-*.jsonl
# every jump, with what came before it
jq -c 'select(.k=="geo.jump")' diagnostics-*.jsonl
# one user action, from click to the last resize
jq -c 'select(.sid=="k3f9a2" and .a==7)' diagnostics-*.jsonl
# the scoresheet window's lines
jq -c 'select(.page=="scoresheet")' diagnostics-*.jsonl
# dialogs that flashed or changed content
jq -c 'select(.k=="dialog.content" or (.k=="dialog.close" and .d.flash))' diagnostics-*.jsonl
```

## Never recorded

PINs, passwords, tokens or signatures. Diagnostics uses the activity log's redaction
(`domain/activitySummary`: no key named pin, password, token, signature, email, phone,
and so on, and no PIN or long number in text) and the click log's
(`utils/screenText`: no 6-digit run, also grouped like "771 234").
It also leaves out URL queries and fragments, data URLs, JWTs, the text of a
field, a row or a dialog (a dialog keeps its title and a hash of its text; a
button keeps its caption only when it has no digit), and
anything typed into a field.

## OpenBeach

OpenBeach builds from this `src-tauri`, so the sink and the native events are already there.
Its page calls the same commands from the scoretable window at `http://localhost`
(ACL: `capabilities/diagnostics.json`):

- `diagnostics_append({ lines: string[] }) -> number`: at most 500 lines per call, each one a JSON object of up to 16 KB with no line break. An invalid line refuses the whole call. It returns the number of lines written (lines past the day's 20 MB are dropped).
- `diagnostics_read() -> string`: the newest 2 days of lines, oldest first, at most 3 MiB (the newest kept, starting at a whole line). Options > Logs > "Send to support" uploads it.
- `diagnostics_native({ on: boolean }) -> boolean`: turns the native window events on or off. `OPENVOLLEY_DIAGNOSTICS=1` keeps them on. It returns whether they are on.
