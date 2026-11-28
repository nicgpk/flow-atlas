# How Flow Atlas works

## Read the map

The solid line is the main path. A dashed line shows the selected alternate, including the point where it leaves the main path and any shared ending. Select a step on either line to inspect its trigger, screenshot and observed values. **Play walkthrough** moves the selection through the active path. On a phone, the same map runs from top to bottom. [Open the local map](http://127.0.0.1:4328/)

## Describe one flow

Put `flow-atlas.config.json` in your project. Each flow names a page, the region to exercise and the values to read from that region. This example connects to a running app and checks that submitting a draft puts it into review.

```json
{
  "name": "My app",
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
    },
    "paths": [{ "id": "main", "title": "Submit for review", "steps": ["draft", "review"] }]
  }]
}
```

Use selectors and expected text from your app. `root` defaults to `body`. An observation reads the text of a matching element. To read an input, use `{"selector":"input[name=title]","property":"value"}`. Use `checked` for a checkbox. Expected values are strings. The optional `ready` selector identifies a visible control inside the root. It defaults to the first observed selector.

A step can click, fill, select, check or press a key. For example, `{"fill":"input[name=title]","value":"My draft"}` edits an input and `{"press":"input[name=title]","value":"Enter"}` submits it. Actions run in the order listed.

To add a branch, give the differing steps their own IDs, then add another path. In the starter, the main path is `draft → review → approved`. The revision path is `draft → review → edits → resubmitted → approved`. Both paths use the same approval step. [Complete two-path example](../examples/review/flow-atlas.config.json)

## Connect and capture

| Target | Configuration | How it runs |
| --- | --- | --- |
| Running web app | `baseURL` | Start your app’s development server. Chromium opens its URL and follows the configured paths. |
| Static site | `publicDir` | Point to a published folder relative to the config. Flow Atlas serves its files and also offers interactive recording. Use relative asset links for the embedded recorder. |

Install the capture tools in the Flow Atlas checkout. Use `--config` for both commands so the CLI and viewer open the same project. A trailing flow ID limits capture to one flow.

```sh
npm install
npx playwright install chromium
npm run capture -- --config ../my-app/flow-atlas.config.json submission
npm start -- --config ../my-app/flow-atlas.config.json
```

You can also set `FLOW_ATLAS_CONFIG` or launch the entry points from a directory containing `flow-atlas.config.json`. Use `CHROME_PATH` to select an installed Chromium executable. A project keeps its report, screenshots and recordings under `.flow-atlas/` beside its configuration. The bundled review example includes an initial report for immediate playback.

## Verify, record and compare

Each path starts in a fresh Chromium context. At each checkpoint Flow Atlas reads the declared values, saves a screenshot of the selected region and checks the result. If a check fails, the captured step shows the difference and later steps in that path are marked unverified. [Capture runner](../lib/capture.mjs)

For a `publicDir` project, choose **More tools → Record a walkthrough** and use the target page. Keep and name the checkpoints, then select **Save & verify**. The recorder and the capture runner use the same observation selectors. A `baseURL` project uses the actions declared in its configuration.

**Compare captures** shows changes in the steps, their order, observed values and verification results. The viewer watches each static flow’s page by default. Use the flow’s optional `source` array to list additional files relative to `publicDir`, or relative to the config for a running app. Set `FLOW_WATCH=0` to turn off file watching. **Recheck live app** runs the selected flow on demand. [Comparison logic](../lib/compare.mjs)

## Share or edit the film

**Share → Download HTML** exports the displayed map or comparison and embeds its screenshots. Sharing an alternate includes its main path for context. Sharing the main path includes its alternates. **Copy local link** opens the selected step on the machine running that viewer.

To edit the nine-second example film, change its HTML composition. From `demo/film`, run `npm run dev` for the HyperFrames editor, `npm run check` to check the composition and `npm run render` to rebuild the MP4 and README poster. Rendering requires FFmpeg. [Film source](../demo/film/index.html) · [Visual style](../demo/film/DESIGN.md)

<details>
<summary>Open the earlier portfolio examples</summary>

Run `npm start -- --portfolio` to view the saved deployment, discount and promotion flows. With that portfolio checkout in a sibling folder named `Portfolio`, or with `PORTFOLIO_DIR` set to its path, you can recapture it using `npm run capture -- --portfolio`. The original flow IDs and local step links still work in this mode. [Offline promotion walkthrough](../public/examples/promotion-audience-walkthrough.html?raw=true)

</details>
