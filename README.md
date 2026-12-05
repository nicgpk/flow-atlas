# Flow Atlas

Flow Atlas turns a journey through your web app into a map. Follow a branch and select any step to see what happened on screen.

## See it in nine seconds

[![A draft goes into review. The main path leads to approval. A revision branch passes through Changes requested and Back in review before rejoining at Approved.](demo/walkthrough.jpg)](demo/walkthrough.mp4)

A draft goes into review, takes a detour for changes and rejoins the main path at approval. [Watch the clip](demo/walkthrough.mp4) · [HyperFrames source](demo/film/index.html)

## How you use it

[![Four-step Flow Atlas workflow: record a journey in Chromium with the floating recorder HUD, map and pin a baseline, compare later runs against that pinned baseline, and export a standalone offline HTML walkthrough.](demo/usage.jpg)](demo/usage.mp4)

Record clicks in Chromium with no JSON, capture and pin a baseline, catch changes side by side, and export one offline HTML walkthrough. [Watch the workflow clip](demo/usage.mp4) · [HyperFrames source](demo/usage-film/index.html)

## Try the map

Explore the interactive map directly in your browser—choose **Play walkthrough** or select any step to see its screenshot. This is the exact same self-contained file a teammate gets from **Share → Download HTML**, and it works offline too. [Open live example](https://nicgpk.github.io/flow-atlas/) · [Download offline HTML](public/examples/review-walkthrough.html?raw=true)

To explore the live local viewer, run `npm start` from this checkout with Node.js 22 or newer. [Open the local demo](http://127.0.0.1:4328/)

Try the same map on a real drawing or note-editing flow. Follow a branch, zoom in, or inspect the screenshot from an incorrect save. [Open production examples](https://nicgpk.github.io/flow-atlas/graph-preview.html) · [Download offline HTML](public/examples/graph-preview.html?raw=true) · [Browser app tests](evaluation/production-repos/) · [Signed-in app tests](evaluation/fullstack/)

## Quick start

Requires Node.js 22 or newer. If capture needs a browser, run `npx playwright install chromium` once or set `CHROME_PATH`.

### From this repo

```sh
npm start                 # start the viewer and capture examples/review
npm run capture           # run headless capture for the configured target
npm test                  # unit tests
npm run test:browser      # Chromium end-to-end tests
```

### Map your own project

Install Flow Atlas from npm (or download the [offline tarball](releases/flow-atlas-0.2.0.tgz?raw=true)):

```sh
npm install -D @ngweepk/flow-atlas
```

#### Designer quick start (no JSON needed)

Start your app, then record a visual-first flow directly in Chromium:

```sh
npx flow-atlas record http://localhost:3000/checkout
npx flow-atlas record http://localhost:3000/checkout --mobile
npx flow-atlas record http://localhost:3000/checkout --path declined --title "Declined card"
```

Click through your app, press **+ Capture step** (or `Alt+Shift+S`) at each key screen, and select **Save & finish** to write `flow-atlas.config.json` automatically (pass `--capture` to take screenshots right away).

#### Or configure manually

```sh
npx flow-atlas init
```

Edit `flow-atlas.config.json` with your app URL (or `publicDir`), optional selectors and expected values. Start your app, then run:

```sh
npx flow-atlas
```

Open the printed URL (`http://127.0.0.1:4328/` by default) to explore your map.

## CLI commands & env vars

| Command | Description |
| --- | --- |
| `flow-atlas init` | Create a two-step starter `flow-atlas.config.json` in the current folder. |
| `flow-atlas record <url> [--config <file>] [--flow <id>] [--title <name>] [--path <id>] [--mobile] [--viewport <WxH>] [--capture]` | Open `<url>` in Chromium with a floating recorder HUD to save a visual-first flow or branch (`--mobile` sets `390×844`). |
| `flow-atlas [--config <file>]` | Start the local viewer and capture configured flows (`--portfolio` loads the saved portfolio flows in this repo). |
| `flow-atlas capture [--config <file>] [--save-baseline] [flowId...]` | Run headless capture for all or listed flows (exits `1` if any scenario is not verified). Pass `--save-baseline` to pin the captured flow(s) in `.flow-atlas/evidence/baseline.json`. |
| `flow-atlas baseline [--config <file>] [--clear]` | Pin the latest capture as the comparison baseline (`.flow-atlas/evidence/baseline.json`), or remove it with `--clear` to compare with the previous run. |
| `flow-atlas export [--config <file>] [--out <file>] [--flow <id>] [--case <id>]` | Write a self-contained offline HTML walkthrough from `.flow-atlas/evidence/report.json` (defaults to `<flowId>-walkthrough.html`). |
| `flow-atlas --help` (`-h`) | Print CLI usage and flags. |

Environment variables:
- `CHROME_PATH` — Chromium/Chrome/Edge executable path if not using Playwright's bundled browser.
- `FLOW_ATLAS_CONFIG` — config file path when `--config` is omitted (defaults to `./flow-atlas.config.json`).
- `FLOW_WATCH=0` — disable automatic recapture when watched source files change.
- `PORT` — local viewer port (default `4328`, bound to `127.0.0.1`).

## `flow-atlas.config.json` cheat sheet

```json
{
  "baseURL": "http://localhost:3000/",
  "timeout": 6500,
  "viewport": { "width": 1280, "height": 900 },
  "flows": [{
    "id": "review",
    "title": "Submit for review",
    "path": "drafts/new",
    "root": "main",
    "observe": {
      "Status": "[data-status]",
      "Title": { "selector": "input[name=title]", "property": "value", "required": true },
      "Error": { "selector": "[role=alert]", "property": "visible" }
    },
    "steps": {
      "draft": { "title": "Draft", "expect": { "Status": "Draft", "Error": "false" } },
      "review": {
        "title": "In review",
        "trigger": "Submit draft",
        "actions": [{ "fill": "input[name=title]", "value": "Release notes" }, { "click": "#submit" }],
        "expect": { "Status": { "contains": "review" }, "Title": { "match": "^Release" } }
      },
      "edits": { "title": "Changes requested", "actions": [{ "click": "#request" }], "expect": { "Status": "Changes requested" } },
      "approved": { "title": "Approved", "actions": [{ "click": "#approve" }], "expect": { "Status": "Approved" } }
    },
    "paths": [
      { "id": "main", "title": "Approve a draft", "steps": ["draft", "review", "approved"] },
      { "id": "revisions", "title": "Request changes", "steps": ["draft", "review", "edits", "approved"] }
    ]
  }]
}
```

| Field | Options & behavior |
| --- | --- |
| Target (`baseURL` or `publicDir`) | Set **one**: `baseURL` for a running HTTP(S) app, or `publicDir` (relative folder) so Flow Atlas serves the static site and enables interactive recording. Optional per-flow `path` (default `/`), `root` (default `body`), `ready` (default first `observe` selector, or `root` visibility when `observe` is omitted), and `source` files to watch. |
| Timing & size (top-level or per-flow) | `timeout` (ms, default `6500`), `checkpointTimeout` (ms, overrides how long each step polls before failing `expect`), and `viewport` (`{ "width", "height" }`, default `1280×900`). |
| `observe` | Optional for visual-first flows (omit or `{}` to verify via screenshot capture and enable visual diffing in **Compare captures**). Selector string (reads `textContent`) or `{ selector, property: "value" \| "checked" \| "textContent" \| "visible", required?: true }`. Missing elements return `""` (or `"false"` for `"visible"`) unless `required: true`. |
| `actions` | Ordered array of `{ "click": "<sel>" }`, `{ "goto": "/path" }`, or `{ "<verb>": "<sel>", "value": ... }` for `fill`, `select`, `check` (boolean), or `press` (key name). |
| `expect` | Optional for visual-first steps (omit or `{}`). Map of `observe` names to exact strings, `{ "contains": "..." }`, or `{ "match": "regex" }`. |
| `paths` | Optional list of routes; put `main` first, then alternate branch step-ID lists. Reusing step IDs draws forks and joins (see [two-path example](examples/review/flow-atlas.config.json)). |

## Using the viewer

- **Navigate & zoom:** Pick a route in **Choose a walkthrough**, select nodes on the map, or focus a node and use arrow keys (`←`/`↑`/`→`/`↓`). Use **−** / **Fit** / **+** to resize the map, **Play walkthrough** to step through frames, and click any screenshot to enlarge it.
- **Status badges:** Paths with failed checks show `[!]` (`[!] Needs review`); incomplete paths show `[?]` (`[?] Unverified`). Open **Inspect evidence** on a step to compare expected vs. observed values.
- **More tools:** **Compare captures** shows changed values and side-by-side before/after screenshots; use **Pin current as baseline** (then **Update baseline** or **Clear baseline**) to compare future runs against a saved baseline instead of only the previous run. **Record a walkthrough** (available for `publicDir` projects) captures interactive checkpoints and runs **Save & verify**; **Recheck live app** reruns the active flow on demand.
- **Share → Download HTML:** Exports the current map (or comparison) with embedded screenshots as a single offline HTML file, or use **Copy local link** for this machine.

For configuration details, auth/database guidance, and demo film scripts, see [How Flow Atlas works](docs/how-it-works.md).

## License

[MIT](LICENSE)
