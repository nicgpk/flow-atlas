# Flow Atlas

Flow Atlas records what happens when someone takes a different path through a product. Each step pairs a screenshot with the values and actions on screen, so you can see exactly where the behavior changed.

## See it in nine seconds

[![After the audience changes from App users to Members, Confirm activation changes to Review & go live.](demo/walkthrough.jpg)](demo/walkthrough.mp4)

Review a promotion for **App users**, then switch the audience to **Members**. The button changes from **Confirm activation** to **Review & go live**. The two captured steps show why the promotion needs a fresh review. [Watch the clip](demo/walkthrough.mp4) · [HyperFrames source](demo/film/index.html)

## Try it locally

From the repository root with Node.js 22 or later, run

```sh
npm start
```

Choose **Play walkthrough** to replay a saved journey, or step through it with the arrows. **Inspect evidence** shows the values and checks for that step. [Open the interactive demo](http://127.0.0.1:4328/)

| Try a different path | What to look for |
| --- | --- |
| [Promotion activation](http://127.0.0.1:4328/?flow=activation&case=edit-review&step=edited) | Changing the audience to Members requires a fresh review. |
| [Deployment preview](http://127.0.0.1:4328/?flow=deployment&case=refresh&step=refreshed) | Refreshing mid-setup restores the original environment name. |
| [Discount stacking](http://127.0.0.1:4328/?flow=discounts&case=rate-at-min&step=boundary) | A zero room rate gives a $0.00 total and hides the breakdown. |

## Capture a journey

Place the sample portfolio checkout in a sibling folder named `Portfolio`, or set `PORTFOLIO_DIR` to its path. Install the capture tools and run the promotion journey.

```sh
npm install
npx playwright install chromium
npm run capture -- activation
```

Use `deployment` or `discounts` to capture another journey, or `npm run capture` for all three. In the demo, **More tools → Recheck live app** reruns the selected journey. **Compare captures** shows what changed since the previous run. [How it works](docs/how-it-works.md)

<details>
<summary>Use Flow Atlas in another project</summary>

**To share a walkthrough**, choose **Share → Download HTML**. A teammate can open the file offline in a browser with the screenshots and playback controls included. [Download the example HTML](public/examples/promotion-audience-walkthrough.html?raw=true)

**To capture another app**, adapt this checkout. Connect its page to the local server, define one journey’s actions and expected values, and add a reader for its controls. Once the page is connected, the recorder can save more paths through it. [Files to adapt](docs/how-it-works.md#capture-a-different-app)

</details>

## What the capture verified

The bundled run verified **46 checkpoints across 14 scenarios**. In a separate test, changing the promotion code left **Confirm activation** available after the audience edit. Flow Atlas flagged the changed button and kept both screenshots. [Bundled report](evidence/report.json) · [View the tested comparison](http://127.0.0.1:4328/?flow=activation&view=example)

Run `npm test` for the model checks. With the portfolio and Chromium available, `npm run test:browser` exercises recording, replay, sharing and change detection in a temporary copy.
