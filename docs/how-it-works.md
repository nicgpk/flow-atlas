# How Flow Atlas works

## Follow one change

Open the promotion walkthrough at **Review required again**. The previous step offered **Confirm activation**. After the audience changed to Members, the button read **Review & go live**. Use the arrows to move between those screens, then open **Inspect evidence** to see the audience, button label and checks from each step. [Open this step in the local demo](http://127.0.0.1:4328/?flow=activation&case=edit-review&step=edited)

## Capture and verify

1. **Choose a path.** Each journey defines a portfolio page, the controls to exercise and the values expected at each checkpoint. Some cases come from the controls themselves. For example, the room-rate field supplies the minimum, maximum and step used to test its boundaries. [Journey definitions](../flows/portfolio.mjs) · [Boundary cases](../lib/boundaries.mjs)
2. **Run the actions.** Playwright starts each scenario in a fresh Chromium browser context. At each checkpoint, Flow Atlas reads the visible state, takes a screenshot of the demo and compares the observed values with the expected ones. [State readers](../public/observations.js) · [Capture runner](../lib/capture.mjs)
3. **Read the result.** A checkpoint is verified when its checks pass. If a value differs, the checkpoint keeps its screenshot and actual values for review. If an action fails or a check differs, later checkpoints in that scenario are marked unverified. Source branches identify relevant code and show which rules have a verified scenario.

To capture your own path, choose **More tools → Record a walkthrough** and interact with the demo. Rename or deselect the suggested checkpoints, then choose **Save & verify**. Deselecting an intermediate checkpoint keeps the actions needed to reach the next one. The recipe is saved under `recordings/` and replayed in a fresh browser. [Recording and replay](../lib/recordings.mjs)

## Compare two runs

**Recheck live app** captures all scenarios for the selected journey. **Compare captures** compares that journey with its previous run, including added or removed steps, their order, triggers, observed values and verification status. Screenshots illustrate the differences. In the bundled comparison, an isolated change left **Confirm activation** available after an audience edit. [View the tested comparison](http://127.0.0.1:4328/?flow=activation&view=example) · [Comparison logic](../lib/compare.mjs)

The server watches the portfolio files listed for each journey and queues a capture when they change. On startup it also checks for stale source fingerprints. Set `FLOW_WATCH=0` to disable live file watching. The latest report is written to `evidence/report.json`, and identical screenshots share a file in `evidence/images/`.

## Share the result

**Share → Download HTML** packages the current view and its screenshots into one offline file. Sharing an alternate path includes its main path for context. Sharing a main path includes all its alternates. Sharing a comparison includes the displayed differences and available before-and-after screenshots. Download again after a new run to share the updated evidence. [Snapshot exporter](../public/snapshot.js)
