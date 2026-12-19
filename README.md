# Flow Atlas

Flow Atlas turns every journey through your web app into an interactive visual map—from a bird's-eye multi-flow **Atlas** of your entire app down to individual branches, expectations, and pixel diffs.

[Open live Atlas demo](https://nicgpk.github.io/flow-atlas/) · [Download offline Atlas](public/examples/atlas-demo.html?raw=true) · [Quick start](#quick-start)

```sh
npx skills add nicgpk/flow-atlas --skill flow-atlas
npx @ngweepk/flow-atlas discover http://localhost:3000 --capture
```

[![Flow Atlas full-screen multi-flow Atlas overview showing five cross-linked PayFlow billing flows, draggable clusters, dot-grid canvas, and floating install pill.](https://raw.githubusercontent.com/nicgpk/flow-atlas/main/demo/atlas-overview.png)](https://nicgpk.github.io/flow-atlas/)

| Multi-branch Checkout flow | 5-flow Atlas (Dark Mode) |
| --- | --- |
| [![Multi-branch Checkout flow map with distributed port routing, matted thumbnails, and de-conflicted pills.](https://raw.githubusercontent.com/nicgpk/flow-atlas/main/demo/flow-inspector.png)](https://nicgpk.github.io/flow-atlas/#flow-1-step-0-0) | [![5-flow PayFlow Billing Suite Atlas in Dark Mode with live cross-flow links and radial theme reveal.](https://raw.githubusercontent.com/nicgpk/flow-atlas/main/demo/atlas-dark.png)](https://nicgpk.github.io/flow-atlas/) |

## Try the map

- **Multi-flow Atlas demo (5 PayFlow flows, collapsible & draggable clusters, Step Inspector, offline feedback):** [Open live Atlas demo](https://nicgpk.github.io/flow-atlas/) · [Direct link](https://nicgpk.github.io/flow-atlas/atlas-demo.html) · [Download offline Atlas](public/examples/atlas-demo.html?raw=true)
- **Single-flow review walkthrough:** [Open walkthrough](https://nicgpk.github.io/flow-atlas/review-walkthrough.html) · [Download offline HTML](public/examples/review-walkthrough.html?raw=true)
- **Production & signed-in app examples:** [Open production examples](https://nicgpk.github.io/flow-atlas/graph-preview.html) · [Download offline HTML](public/examples/graph-preview.html?raw=true) · [Browser app tests](evaluation/production-repos/) · [Signed-in app tests](evaluation/fullstack/)
- **Local live viewer:** Run `npm start` from this checkout with Node.js 22+ and open [`http://127.0.0.1:4328/`](http://127.0.0.1:4328/).
- **Demo clips:** [Watch the 9s walkthrough clip](demo/walkthrough.mp4) ([HyperFrames source](demo/film/index.html)) · [Watch the 5-step workflow clip](demo/usage.mp4) ([HyperFrames source](demo/usage-film/index.html))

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

Install Flow Atlas from npm (or download the [offline tarball](releases/flow-atlas-0.5.0.tgz?raw=true)):

```sh
npm install -D @ngweepk/flow-atlas
```

#### Auto-discover your whole app (no JSON needed)

Install as a coding agent skill or run the CLI directly against your app to crawl safe same-origin routes and interactive states into a cross-linked multi-flow Atlas:

```sh
npx skills add nicgpk/flow-atlas --skill flow-atlas
npx @ngweepk/flow-atlas discover http://localhost:3000 --capture
npx @ngweepk/flow-atlas discover http://localhost:3000 --routes-dir . --capture
npx @ngweepk/flow-atlas export --all --out flow-atlas.html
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
| `flow-atlas [--config <file>] [--agent <preset\|cmd>]` | Start the local viewer and capture configured flows (`--portfolio` loads the saved portfolio flows; `--agent codex\|herdr\|claude\|"<cmd>"` pre-connects a local CLI coding agent). |
| `flow-atlas capture [--config <file>] [--save-baseline] [flowId...]` | Run headless capture for all or listed flows (exits `1` if any scenario is not verified). Pass `--save-baseline` to pin the captured flow(s) in `.flow-atlas/evidence/baseline.json`. |
| `flow-atlas baseline [--config <file>] [--clear]` | Pin the latest capture as the comparison baseline (`.flow-atlas/evidence/baseline.json`), or remove it with `--clear` to compare with the previous run. |
| `flow-atlas export [--config <file>] [--out <file>] [--flow <id>] [--case <id>] [--all]` | Write a self-contained offline HTML walkthrough from `.flow-atlas/evidence/report.json` (or a multi-flow bird's-eye Atlas with `--all`). |
| `flow-atlas feedback [--config <file>] [--flow <id>] [--json] [--all] [--resolve <id>] [--resolution <note>] [--import <url\|token\|file>]` | Print open UI feedback (Markdown or JSON), import a review link/token/JSON, or mark feedback resolved. |
| `flow-atlas mcp [--config <file>] [--print-config]` | Start the local stdio MCP server (`list_feedback`, `resolve_pin`, `import_feedback`, `get_flow_summary`, `capture_flows`, `discover_app`), or print a `.mcp.json` snippet. |
| `flow-atlas --help` (`-h`) | Print CLI usage and flags. |

Environment variables:
- `CHROME_PATH` — Chromium/Chrome/Edge executable path if not using Playwright's bundled browser.
- `FLOW_ATLAS_AGENT` — pre-connect a local CLI agent preset (`codex`, `herdr`, `claude`) or custom command template.
- `FLOW_ATLAS_CONFIG` — config file path when `--config` is omitted (defaults to `./flow-atlas.config.json`).
- `FLOW_WATCH=0` — disable automatic recapture when watched source files change.
- `PORT` — local viewer port (default `4328`, bound to `127.0.0.1`).

### Connect a local coding agent (direct dispatch or MCP)

In the live local viewer, click **Agent** in the top bar (or launch with `--agent codex` / `--agent herdr` / `--agent claude`) to connect a local CLI agent directly—or click **Skip** and reconnect anytime:

[![Screenshot feedback lightbox showing DOM element targeting and one-click Send to Codex dispatch.](https://raw.githubusercontent.com/nicgpk/flow-atlas/main/demo/agent-feedback.png)](https://nicgpk.github.io/flow-atlas/)

- **One-click dispatch:** Send open feedback directly from the screenshot lightbox (**`Send to <Agent>`** or per-item **`Send`**), the **Feedback** drawer, or the **Agent** popover—or toggle **Auto-send new feedback** (`Save & Send`) to dispatch as soon as you save.
- **Live progress & auto-resolve:** Runs are queued sequentially on your local machine with live status, **Cancel**, automatic resolution with the agent's summary on exit `0`, and automatic re-capture so screenshots update in place.
- **Safe offline sharing:** Exported HTML files (`Share → Download HTML`) stay strictly review-only—reviewers can leave local feedback and copy a `#pins=` review link back to you with zero agent triggers exposed.

For editor-driven workflows, you can also add Flow Atlas to your project's `.mcp.json` (or `.cursor/mcp.json`) so any MCP-capable coding agent can read open feedback with screenshots, resolve items, import review links, discover routes (`discover_app`), and re-capture flows with zero copy-paste:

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

Flow Atlas also auto-updates `.flow-atlas/FEEDBACK.md` whenever feedback changes, so you can reference `@.flow-atlas/FEEDBACK.md` directly in any editor or chat.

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

- **Bird's-eye Atlas & full-screen dot-grid canvas:** Multi-flow projects open on a `100vw × 100dvh` pan/zoom-synced dot-grid **Atlas** overview showing all flows as health-coded, draggable clusters (drag cluster headers to rearrange with live border-to-border cross-link re-routing, `Shift+Drag` 20px snap, and one-click **Reset**), unclipped matted thumbnails, and thumbnail-anchored multi-branch cubic curves with de-conflicted trigger pills. A single-row frosted-glass HUD pairs a clean breadcrumb switcher (**All flows** / flow dropdown) with borderless actions (**Feedback**, **Agent**, **Share**, **Settings**, and radial light/dark **Theme** reveal).
- **Progressive disclosure & dismissible Step Inspector:** Large clusters (`collapseBranchesThreshold`) start collapsed to their compact main spine with a single branch toggle, and multi-branch Flow views include a **Branches (N)** toggle. Drilling into a flow opens a content-hugging glass **Step Inspector** overlay (`Inspector` button or `×` to dismiss and reclaim the full canvas) while automatically reframing the graph cleanly to the left. Switch between **Screens** and **Compact** density, view **All (N)** branches or filter via the searchable path switcher, hover any node/pill/cluster to trace its route, drag cards or clusters to rearrange (`Shift+Drag` snaps to the 20px grid), and pan/zoom freely (`300%` max, `100%`, `Fit` down to `6%`, `Ctrl+Scroll`, `+`/`-`/`0`/`1`, `?` for shortcuts).
- **Screenshot feedback & direct agent dispatch:** Open any step screenshot (live or offline) to hover-snap DOM elements and leave numbered feedback notes. In the live viewer, send feedback directly to a connected local CLI agent (**Codex**, **Herdr**, **Claude Code**, or custom command) right from the lightbox or **Feedback** drawer, or copy structured Markdown (`Copy for Agent`) and compressed `#pins=` review links. Open feedback badges directly on Atlas clusters and step cards, syncs to `.flow-atlas/FEEDBACK.md`, and can be read/resolved via `flow-atlas feedback` or the local MCP server.
- **Status indicators:** Semantic status pills and node markers highlight verified steps (emerald), intermediate progress (blue), alternate branches/alerts (amber), and failed checks (**Needs review**, rose). Failed steps show the mismatched expectation inline automatically.
- **Compare & baselines:** Open **Compare** in the top bar for a clear **`Baseline → Latest`** view and three-step loop: click **Save as baseline** to lock a reference snapshot, edit your app, and click **Recheck now** right inside Compare (or use **Update baseline** / **Clear baseline** anytime). Review changed values above full-width **Side-by-side** screenshots or switch to **Swipe** to drag across pixel differences.
- **Settings & sharing:** Open **Settings** in the top bar to run **Recheck live app**, launch **Record a walkthrough** (for `publicDir` projects), open the target page, or inspect detected source branches. Choose **Share → Download HTML** to export the full interactive bird's-eye **Atlas** (with drill-down, draggable clusters, floating `Skill | CLI` install pill, and review-only offline feedback) when in **Atlas** view, or the active flow/comparison otherwise—always as a single offline HTML file with embedded thumbnails and Light/Dark support.

For configuration details, auth/database guidance, and demo film scripts, see [How Flow Atlas works](docs/how-it-works.md).

## License

[MIT](LICENSE)
