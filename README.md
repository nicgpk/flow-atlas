# Flow Atlas

Flow Atlas turns every journey through your web app into an interactive visual map—from a bird's-eye multi-flow **Atlas** of your entire app down to individual branches, expectations, and pixel diffs.

## See it in nine seconds

[![Flow Atlas full-bleed visual flowboard showing a draft going into review, branching through Changes requested and Back in review, and rejoining at Approved with a synchronized floating Step Dock.](demo/walkthrough.jpg)](demo/walkthrough.mp4)

Screen-thumbnail cards map the full journey on a dot-grid canvas—a draft enters review, branches for changes, and rejoins at approval with a synchronized floating Step Dock. [Watch the clip](demo/walkthrough.mp4) · [HyperFrames source](demo/film/index.html)

## How you use it

[![Five-step Flow Atlas workflow: record clicks in Chromium, inspect the visual flowboard and save a baseline, hover-snap elements to pin feedback for any coding agent, compare captures side by side or with swipe, and export one interactive offline HTML walkthrough.](demo/usage.jpg)](demo/usage.mp4)

Record clicks in Chromium with no JSON, map branches and save a baseline, hover-snap UI elements to drop pins and copy feedback straight to any coding agent, compare side by side or with swipe after recapturing, and export one interactive offline HTML walkthrough. [Watch the workflow clip](demo/usage.mp4) · [HyperFrames source](demo/usage-film/index.html)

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

Install Flow Atlas from npm (or download the [offline tarball](releases/flow-atlas-0.3.0.tgz?raw=true)):

```sh
npm install -D @ngweepk/flow-atlas
```

#### Auto-discover your whole app (no JSON needed)

Start your app, then crawl safe same-origin routes and interactive states to build a cross-linked multi-flow Atlas in one command:

```sh
npx flow-atlas discover http://localhost:3000 --capture
npx flow-atlas discover http://localhost:3000 --routes-dir . --capture
npx flow-atlas export --all --out flow-atlas.html
```

Discovery never clicks destructive controls (e.g. delete/logout), optionally scans static Next.js/Pages/SvelteKit/HTML routes via `--routes-dir`, stitches flows into `flow-atlas.config.json`, and captures every screen for the **Atlas** overview.

#### Designer quick start (record a specific flow)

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
| `flow-atlas discover <url> [--config <file>] [--routes-dir <dir>] [--name <title>] [--max-pages <n>] [--max-depth <n>] [--mobile] [--viewport <WxH>] [--no-interactions] [--force] [--capture]` | Explore a running app (plus optional static routes) to generate a multi-flow, cross-linked `flow-atlas.config.json` in one pass. |
| `flow-atlas record <url> [--config <file>] [--flow <id>] [--title <name>] [--path <id>] [--mobile] [--viewport <WxH>] [--capture]` | Open `<url>` in Chromium with a floating recorder HUD to save a visual-first flow or branch (`--mobile` sets `390×844`). |
| `flow-atlas [--config <file>]` | Start the local viewer and capture configured flows (`--portfolio` loads the saved portfolio flows in this repo). |
| `flow-atlas capture [--config <file>] [--save-baseline] [flowId...]` | Run headless capture for all or listed flows (exits `1` if any scenario is not verified). Pass `--save-baseline` to pin the captured flow(s) in `.flow-atlas/evidence/baseline.json`. |
| `flow-atlas baseline [--config <file>] [--clear]` | Pin the latest capture as the comparison baseline (`.flow-atlas/evidence/baseline.json`), or remove it with `--clear` to compare with the previous run. |
| `flow-atlas export [--config <file>] [--out <file>] [--flow <id>] [--case <id>] [--all]` | Write a self-contained offline HTML walkthrough from `.flow-atlas/evidence/report.json` (or a multi-flow bird's-eye Atlas with `--all`). |
| `flow-atlas feedback [--config <file>] [--flow <id>] [--json] [--all] [--resolve <pinId>] [--resolution <note>] [--import <url\|token\|file>]` | Print open design feedback pins (Markdown or JSON), import a review link/token/JSON, or mark a pin resolved. |
| `flow-atlas mcp [--config <file>] [--print-config]` | Start the local stdio MCP server (`list_feedback`, `resolve_pin`, `import_feedback`, `get_flow_summary`, `capture_flows`, `discover_app`), or print a `.mcp.json` snippet. |
| `flow-atlas --help` (`-h`) | Print CLI usage and flags. |

Environment variables:
- `CHROME_PATH` — Chromium/Chrome/Edge executable path if not using Playwright's bundled browser.
- `FLOW_ATLAS_CONFIG` — config file path when `--config` is omitted (defaults to `./flow-atlas.config.json`).
- `FLOW_WATCH=0` — disable automatic recapture when watched source files change.
- `PORT` — local viewer port (default `4328`, bound to `127.0.0.1`).

### Connect your coding agent (MCP)

Add Flow Atlas to your project's `.mcp.json` (or `.cursor/mcp.json`) so any MCP-capable coding agent can read open pins with screenshots, resolve pins, import review links, discover routes (`discover_app`), and re-capture flows with zero copy-paste:

```json
{
  "mcpServers": {
    "flow-atlas": {
      "command": "npx",
      "args": ["flow-atlas", "mcp"]
    }
  }
}
```

Flow Atlas also auto-updates `.flow-atlas/FEEDBACK.md` whenever pins change, so you can reference `@.flow-atlas/FEEDBACK.md` directly in any editor or chat.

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
    "links": [
      { "to": "billing", "fromStep": "approved", "toStep": "overview", "label": "Open billing" }
    ],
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
| `observe` | Optional for visual-first flows (omit or `{}` to verify via screenshot capture and enable visual-only diffing in **Compare**). Selector string (reads `textContent`) or `{ selector, property: "value" \| "checked" \| "textContent" \| "visible", required?: true }`. Missing elements return `""` (or `"false"` for `"visible"`) unless `required: true`. |
| `actions` | Ordered array of `{ "click": "<sel>" }`, `{ "goto": "/path" }`, or `{ "<verb>": "<sel>", "value": ... }` for `fill`, `select`, `check` (boolean), or `press` (key name). |
| `expect` | Optional for visual-first steps (omit or `{}`). Map of `observe` names to exact strings, `{ "contains": "..." }`, or `{ "match": "regex" }`. |
| `paths` | Optional list of routes; put `main` first, then alternate branch step-ID lists. Reusing step IDs draws forks and joins (see [two-path example](examples/review/flow-atlas.config.json)). |
| `links` | Optional cross-flow transitions `[{ to, fromStep?, toStep?, label? }]` connecting sections on the **Atlas** overview (Flow Atlas also auto-stitches flows when a step navigates to another flow's `path`). |

## Using the viewer

- **Bird's-eye Atlas & visual flowboard:** Multi-flow projects open on the **Atlas** overview canvas showing all flows as health-coded clusters linked by obstacle-avoiding border-to-border cross-flow connectors and high-contrast intra-section branch wires—click any flow header, link pill, or screen card to drill in, or switch between **Atlas (N)** and **Flow** in the top bar. Switch between **Screens** (screen-thumbnail cards with floating connector pills) and **Compact** density, view **All (N)** branches at once (or filter large branch sets via the searchable path switcher), hover any node or pill to trace its route, and drag cards to rearrange (hold `Shift` to snap to the 20px grid, click **Reset** to restore). Pan with drag, `Space+Drag`, or `Shift+Arrows`; zoom proportionally up to `300%` (including `100%` actual-size and `Fit` down to `6%` on large Atlases) with `−` / `100%` / `+` / `Fit`, `Ctrl+Scroll`, or `+`/`-`/`0`/`1` (click **?** for the full shortcut list). Step through frames with the floating **Step Dock**, `←`/`→`, or **Play**, double-click any card (or click **Expand**) to inspect full-screen, and toggle **Light / Dark** in the top bar.
- **Pin & Prompt design feedback:** Expand any step screenshot (live or offline) to hover-snap DOM elements, drop numbered pins with comments, and copy Markdown feedback (`Copy for Agent`) or compressed `#pins=` review links. Open pins badge directly on Atlas clusters and step cards, sync to `.flow-atlas/FEEDBACK.md`, and can be read/resolved via `flow-atlas feedback` or the local MCP server.
- **Status indicators:** Semantic status pills and node markers highlight verified steps (emerald), intermediate progress (blue), alternate branches/alerts (amber), and failed checks (**Needs review**, rose). Failed steps show the mismatched expectation inline in the Step Dock automatically.
- **Compare & baselines:** Open **Compare** in the top bar for a clear **`Baseline → Latest`** view and three-step loop: click **Save as baseline** to lock a reference snapshot, edit your app, and click **Recheck now** right inside Compare (or use **Update baseline** / **Clear baseline** anytime). Review changed values above full-width **Side-by-side** screenshots or switch to **Swipe** to drag across pixel differences.
- **Settings & sharing:** Open **Settings** in the top bar to run **Recheck live app**, launch **Record a walkthrough** (for `publicDir` projects), open the target page, or inspect detected source branches. Choose **Share → Download HTML** to export the full interactive bird's-eye **Atlas** (with drill-down and offline pinning) when in **Atlas** view, or the active flow/comparison otherwise—always as a single offline HTML file with embedded thumbnails and Light/Dark support.

For configuration details, auth/database guidance, and demo film scripts, see [How Flow Atlas works](docs/how-it-works.md).

## License

[MIT](LICENSE)
