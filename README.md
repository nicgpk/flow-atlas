# Flow Atlas

Flow Atlas records a product walkthrough so you can see what changed at each step. In the promotion demo, changing the audience after review switches the button from **Confirm activation** to **Review & go live**. The capture shows the screen and the button label that explains why another review is needed.

**Try it offline.** Download the [promotion walkthrough HTML](public/examples/promotion-audience-walkthrough.html) and open it in a browser. The file includes the screenshots and playback controls.

## Run the demo

With Node.js 22 or later, run this from the project root to view the bundled captures.

```sh
npm start
```

Open [Flow Atlas on localhost](http://127.0.0.1:4328/). Choose a walkthrough and press **Play walkthrough**, or use the arrows to move one step at a time. **Inspect evidence** shows the observed values and checks. **Flow map** shows where an alternate path starts.

| Journey | What the saved capture shows |
| --- | --- |
| [Promotion activation](http://127.0.0.1:4328/?flow=activation&case=edit-review&step=edited) | Changing the audience to Members requires a fresh review. |
| [Deployment preview](http://127.0.0.1:4328/?flow=deployment&case=refresh&step=refreshed) | Refreshing mid-setup restores the original environment name. |
| [Discount stacking](http://127.0.0.1:4328/?flow=discounts&case=rate-at-min&step=boundary) | A zero room rate gives a $0.00 total and hides the breakdown. |

## How it works

**Play walkthrough** steps through a saved run. **More tools → Recheck live app** runs the selected journey in Chromium and saves new evidence. **Compare captures** shows which values, actions or steps changed since that journey’s previous run. [How capture, verification and comparison work](docs/how-it-works.md)

To capture the portfolio yourself, place its checkout in a sibling folder named `Portfolio`, or set `PORTFOLIO_DIR` to its path before starting the server. Install the capture dependencies and run one journey.

```sh
npm install
npx playwright install chromium
npm run capture -- activation
```

You can also set `CHROME_PATH` to an installed Chromium executable. Use `deployment` or `discounts` to capture another journey, or `npm run capture` for all three.

## Share and verify

Choose **Share → Download HTML** to give someone a self-contained walkthrough that opens at the selected step. **Copy local link** returns a shortcut for the machine running Flow Atlas.

Run `npm test` for the model checks. With the portfolio and Chromium available, run `npm run test:browser` to exercise recording, replay, offline sharing and change detection in a temporary portfolio copy.
