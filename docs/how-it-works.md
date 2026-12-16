# How Flow Atlas works

## Read the map

Solid arrows trace the selected path with clickable action pills along each connector. Dashed arrows show alternate routes through a fork or join. Select any step card to inspect its trigger, state delta, and status in the floating **Step Dock**, or double-click a card (or click **Expand**) to enlarge its screenshot. Switch between **Screens** and **Compact** density, toggle **All** branches on multi-branch flows, drag cards to rearrange (with `Shift` to snap and **Reset** to restore), pan/zoom the dot-grid canvas, and click **Play** to animate through the route. On a phone, the same map runs from top to bottom. [Open the local map](http://127.0.0.1:4328/)

A neutral ring marks the start, blue dots mark intermediate steps, an amber diamond marks the first distinct step of an alternate branch, and an emerald dot with a soft halo marks a verified finish. A failed check shows **Needs review** with a rose diamond. A dashed ring means **Unverified**.

In the production examples, choose **Discard an edit** under **SVG-Edit · Wrong save action** to inspect a captured mismatch. [Open the production examples](http://127.0.0.1:4328/examples/graph-preview.html)

## Describe one flow

To generate a visual-first flow without writing JSON, start your app and run `npx flow-atlas record http://localhost:3000/checkout` (pass `--mobile` for `390×844` or `--path <id> --title "<name>"` to record an alternate branch). Or run `npx flow-atlas init` in your project to create an editable two-step flow with DOM checks. Point it at a page in your running app and optionally choose a value to observe before and after one action. Here a click changes a draft’s status.

```json
{
  "baseURL": "http://localhost:3000/",
  "flows": [{
    "id": "submission",
    "title": "Submit a draft",
    "path": "drafts/new",
    "root": "main",
    "observe": { "Status": "[data-status]" },
    "steps": {
      "draft": { "title": "Draft", "expect": { "Status": "Draft" } },
      "review": {
        "title": "In review",
        "trigger": "Submit for review",
        "actions": [{ "click": "[data-submit]" }],
        "expect": { "Status": "In review" }
      }
    }
  }]
}
```

Use selectors and expected text from your app, or omit `observe` and `expect` for visual-first flows (when `observe` is omitted or `{}`, Flow Atlas waits for `root` visibility, marks successful steps verified, and highlights screenshot changes in **Compare**). `root` defaults to `body`. An observation reads the text of a matching element (`textContent`), or use `{"selector":"input[name=title]","property":"value"}` for an input, `"checked"` for a checkbox, or `"visible"` to record `"true"`/`"false"` based on whether the element exists and is visible. Missing elements evaluate to `""` (or `"false"` for `"visible"`) unless `"required": true` is set, so conditional drawers or modals do not fail earlier steps. Expected values in `expect` (optional per step) can be exact strings, `{"contains":"..."}`, or `{"match":"regex"}`. The optional `ready` selector identifies a visible control inside the root and defaults to the first observed selector, or `root` visibility when `observe` is omitted. Optional `timeout` (ms, default `6500`), `checkpointTimeout` (ms), and `viewport` (`{"width":1280,"height":900}`) can be set at top level or overridden per flow.

A step can click, fill, select, check, press a key, or navigate (`{"goto":"/path"}` on the same origin). For example, `{"fill":"input[name=title]","value":"My draft"}` edits an input and `{"press":"input[name=title]","value":"Enter"}` submits it. Actions run in the order listed.

One path follows the steps in order. To draw a branch, add a `paths` array. List the `main` path first, then the alternate. Each path has an `id`, a `title` and an ordered list of step IDs. Reuse an ID where the paths meet. In the demo, both paths end at `approved`. [Two-path example](../examples/review/flow-atlas.config.json)

## Connect and capture

| Target | Configuration | How it runs |
| --- | --- | --- |
| Running web app | `baseURL` | Start your app’s development server. Chromium opens its URL and follows the configured paths. |
| Static site | `publicDir` | Point to a published folder relative to the config. Flow Atlas serves its files and also offers interactive recording. Use relative asset links for the embedded recorder. |

After installing the package, run `npx flow-atlas` beside your config (or record directly into `flow-atlas.config.json` with `npx flow-atlas record <url> [--capture]`). The viewer prints its local URL and captures new flows automatically. Reopen it later to see the saved map. Reports, pinned baselines (`.flow-atlas/evidence/baseline.json`), screenshots and recordings live in `.flow-atlas/` beside the config. [Install in your project](../README.md#map-your-own-project)

To run a headless capture without starting the viewer (exiting with code 1 if any scenario fails verification), run `npx flow-atlas capture [--save-baseline] [flowId...]` (add `--save-baseline` to pin the captured flow(s) as the comparison baseline). To explore a running app and generate a multi-flow, cross-linked config automatically, run `npx flow-atlas discover <url> [--routes-dir <dir>] --capture`. Run `npx flow-atlas baseline` to pin the latest saved capture later, or `npx flow-atlas baseline --clear` to remove the pinned baseline. To write a standalone offline HTML walkthrough (or full multi-flow Atlas with `--all`) from the saved report without launching a browser, run `npx flow-atlas export [--out <file>] [--flow <id>] [--case <id>] [--all]`.

Commit the package archive, config, `package.json` and lockfile with your project. Teammates can then run `npm ci`, start the app and run `npx flow-atlas`.

If capture needs a browser, run `npx playwright install chromium` once or set `CHROME_PATH` to your Chromium executable. To use a config elsewhere, pass `--config path/to/flow-atlas.config.json` or set `FLOW_ATLAS_CONFIG`.

## Verify, record and compare

Each path starts in a fresh Chromium context. At each checkpoint Flow Atlas reads the declared values, saves a screenshot of the selected region and checks the result. If a check fails, the captured step shows the difference and later steps in that path are marked unverified. [Capture runner](../lib/capture.mjs)

For signed-in flows, sign in at the start of each path. Each browser gets fresh cookies. The app database keeps earlier writes. Give each run its own test data and check the record the user changed. [Gitea and PocketBase examples](../evaluation/fullstack/)

For a `publicDir` project, choose **Settings → Record a walkthrough** and use the target page. Keep and name the checkpoints, then select **Save & verify**. The recorder and the capture runner use the same observation selectors. A `baseURL` project uses the actions declared in its configuration.

**Compare** shows changes in the steps, their order, observed values, verification results, and—for visual-first flows without `observe`—changed screenshots in **Side-by-side** or **Swipe** view. By default, each capture is compared against the previous run. To compare later captures against a fixed reference instead, click **Save as baseline** in **Compare**, edit your app, and click **Recheck now** right in the Compare bar (or use **Update baseline** / **Clear baseline**, or `npx flow-atlas capture --save-baseline` and `npx flow-atlas baseline [--clear]` from the CLI). Saving a baseline writes `.flow-atlas/evidence/baseline.json`; clearing it removes that file and returns future runs to previous-run comparisons. [Comparison logic](../lib/compare.mjs)

The viewer watches each static flow’s page by default. Use the flow’s optional `source` array to list additional files relative to `publicDir`, or relative to the config for a running app. Set `FLOW_WATCH=0` to turn off file watching. **Recheck now** (in **Compare**) and **Settings → Recheck live app** run the selected flow on demand.

## Pin feedback for coding agents

Expand any step screenshot (in **Flow** or **Compare**, or inside an exported offline HTML file) to hover over captured UI elements and drop numbered pins with comments.

- **Local viewer:** Pins save to `.flow-atlas/feedback.json` (and mirror to `.flow-atlas/FEEDBACK.md`) and appear as count badges on canvas cards and in the top-bar **Feedback** drawer.
- **Zero-copy-paste MCP server:** Run `npx flow-atlas mcp` over local stdio (zero hosting, zero ports) via `.mcp.json` (`npx flow-atlas mcp --print-config`) to expose `list_feedback` (with step screenshots), `resolve_pin`, `import_feedback`, `get_flow_summary`, `capture_flows`, and `discover_app`.
- **Offline HTML exports & review links:** Existing pins are embedded in the file; reviewers can drop new pins offline (persisted in `localStorage`) and click **Copy review link** (creates a compressed `#pins=...` URL or `flow-atlas-pins:...` token) instead of downloading JSON. Pull shared pins into your repo via **Feedback → Import link**, `npx flow-atlas feedback --import <url|token|file>`, or the MCP `import_feedback` tool.
- **CLI / `AGENTS.md` fallback:** For agents without MCP, reference `@.flow-atlas/FEEDBACK.md`, paste **Copy for Agent**, or add this snippet to your project’s `AGENTS.md`:

```md
When asked to fix Flow Atlas feedback, run `npx flow-atlas feedback` (or read `.flow-atlas/FEEDBACK.md`), apply the requested UI fixes, run `npx flow-atlas feedback --resolve <pinId> --resolution "<summary>"` for each addressed pin, and run `npx flow-atlas capture` to update the visual comparison.
```

## Share or edit the film

**Share → Download HTML** exports the displayed map or comparison and embeds its screenshots. Sharing an alternate includes its main path for context. Sharing the main path includes its alternates. **Copy local link** opens the selected step on the machine running that viewer.

To edit either README film, change its HTML composition. From `demo/film` (nine-second map walkthrough) or `demo/usage-film` (fourteen-second workflow demo), run `npm run dev` for the HyperFrames editor, `npm run check` to check the composition and `npm run render` to rebuild the MP4 and README poster. Rendering requires FFmpeg. [Map film source](../demo/film/index.html) · [Map visual style](../demo/film/DESIGN.md) · [Workflow film source](../demo/usage-film/index.html) · [Workflow visual style](../demo/usage-film/DESIGN.md)

<details>
<summary>Open the earlier portfolio examples</summary>

From the source checkout, run `npm start -- --portfolio` to view the saved deployment, discount and promotion flows. With that portfolio checkout in a sibling folder named `Portfolio`, or with `PORTFOLIO_DIR` set to its path, you can recapture it using `npm run capture -- --portfolio`. [Offline promotion walkthrough](../public/examples/promotion-audience-walkthrough.html?raw=true)

</details>

From the source checkout, use `npm run capture -- --config path/to/flow-atlas.config.json submission` to recapture one flow by ID. Run `npm test` and `npm run test:browser` for the test suites. Rebuild the downloadable package with `npm pack --pack-destination releases`.
